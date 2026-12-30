package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

//go:embed public
var embedded embed.FS

const version = "3.4.7"

type translation struct {
	Text    string `json:"text"`
	Service string `json:"service"`
	Quality string `json:"quality"`
}
type resultItem struct {
	Text    string `json:"text,omitempty"`
	Service string `json:"service,omitempty"`
	Quality string `json:"quality,omitempty"`
	Error   string `json:"error,omitempty"`
}
type translateRequest struct {
	Texts          []string `json:"texts"`
	SourceLanguage string   `json:"sourceLanguage"`
}
type engine struct {
	client     *http.Client
	googleURL  string
	memoryURL  string
	mu         sync.Mutex
	googleWait time.Time
	memoryWait time.Time
	lastCall   time.Time
}

func newEngine(googleURL, memoryURL string) *engine {
	return &engine{client: &http.Client{Timeout: 18 * time.Second}, googleURL: googleURL, memoryURL: memoryURL}
}
func (e *engine) throttle(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if d := time.Until(e.lastCall.Add(500 * time.Millisecond)); d > 0 {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
		}
	}
	e.lastCall = time.Now()
	return nil
}
func (e *engine) cooldown(provider string) time.Duration {
	e.mu.Lock()
	defer e.mu.Unlock()
	if provider == "google" {
		return time.Until(e.googleWait)
	}
	return time.Until(e.memoryWait)
}
func (e *engine) markLimit(provider string, delay time.Duration) {
	if delay < 2*time.Minute {
		delay = 2 * time.Minute
	}
	if delay > 24*time.Hour {
		delay = 24 * time.Hour
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	deadline := time.Now().Add(delay)
	if provider == "google" {
		if e.googleWait.Before(deadline) {
			e.googleWait = deadline
		}
	}
	if provider == "memory" {
		if e.memoryWait.Before(deadline) {
			e.memoryWait = deadline
		}
	}
}
func retryAfter(s string) time.Duration {
	if n, err := strconv.Atoi(strings.TrimSpace(s)); err == nil && n >= 0 {
		return time.Duration(n) * time.Second
	}
	if t, err := http.ParseTime(s); err == nil {
		return time.Until(t)
	}
	return 2 * time.Minute
}
func (e *engine) getJSON(ctx context.Context, u string, provider string) (any, error) {
	if d := e.cooldown(provider); d > 0 {
		return nil, fmt.Errorf("%s está limitado temporariamente (HTTP 429)", provider)
	}
	if err := e.throttle(ctx); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	res, err := e.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s sem conexão: %w", provider, err)
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		e.markLimit(provider, retryAfter(res.Header.Get("Retry-After")))
		return nil, fmt.Errorf("%s HTTP 429 (limite gratuito atingido)", provider)
	}
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("%s HTTP %d", provider, res.StatusCode)
	}
	dec := json.NewDecoder(io.LimitReader(res.Body, 1024*1024))
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, fmt.Errorf("%s respondeu com dados inválidos: %w", provider, err)
	}
	return v, nil
}
func decodeGoogle(raw any, n int) ([]string, error) {
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		return nil, errors.New("resposta Google não é uma lista")
	}
	// The /translate_a/t web endpoint can return ["Olá", "Tchau"] or [["Olá","en"],["Tchau","en"]].
	out := make([]string, 0, n)
	if n == 1 && len(arr) > 0 {
		if items, ok := arr[0].([]any); ok && len(items) > 0 {
			// Single result may be [["Olá","en"]] or [[["Olá", "Hello"]],null,"en"].
			if first, ok := items[0].(string); ok {
				return []string{first}, nil
			}
			if nested, ok := items[0].([]any); ok && len(nested) > 0 {
				if first, ok := nested[0].(string); ok {
					return []string{first}, nil
				}
			}
		}
	}
	for _, x := range arr {
		if s, ok := x.(string); ok {
			out = append(out, s)
			continue
		}
		if pair, ok := x.([]any); ok && len(pair) > 0 {
			if s, ok := pair[0].(string); ok {
				out = append(out, s)
				continue
			}
		}
		return nil, errors.New("resposta Google inesperada")
	}
	if len(out) != n {
		return nil, fmt.Errorf("Google retornou %d frases para %d enviadas", len(out), n)
	}
	return out, nil
}

var rpgEscapeTokenRE = regexp.MustCompile(`(?i)\\(?:[A-Za-z]+(?:\[[^\]\r\n]*\])?|[{}.!|<>^$\\])`)

func sameBackslashes(src, dst string) bool {
	// A backslash before a non-Latin character (for example Japanese \と)
	// can be literal text, not an RPG Maker escape command. Preserve its count,
	// while requiring every actual escape token to remain exactly unchanged.
	if strings.Count(src, "\\") != strings.Count(dst, "\\") {
		return false
	}
	a := rpgEscapeTokenRE.FindAllString(src, -1)
	b := rpgEscapeTokenRE.FindAllString(dst, -1)
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func cleaned(src, dst, provider string) (resultItem, error) {
	dst = strings.TrimSpace(dst)
	if !utf8.ValidString(dst) || dst == "" {
		return resultItem{}, errors.New("resposta vazia")
	}
	if strings.ContainsAny(dst, "\r\n\u2028\u2029") {
		return resultItem{}, errors.New("resposta alterou as quebras de linha")
	}
	// Do not reject literal backslashes in Japanese or other source text.
	// Reject only added/removed backslashes or changed RPG Maker escape tokens.
	if !sameBackslashes(src, dst) {
		return resultItem{}, errors.New("resposta alterou uma barra invertida ou um comando RPG Maker protegido")
	}
	quality := "traduzido"
	if strings.TrimSpace(src) == dst {
		quality = "sem-alteracao"
	}
	left := src[:len(src)-len(strings.TrimLeft(src, " \t"))]
	right := src[len(strings.TrimRight(src, " \t")):]
	return resultItem{Text: left + dst + right, Service: provider, Quality: quality}, nil
}
func (e *engine) google(ctx context.Context, texts []string, lang string) ([]resultItem, error) {
	u, err := url.Parse(e.googleURL)
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("client", "dict-chrome-ex")
	q.Set("sl", lang)
	q.Set("tl", "pt")
	q.Del("q")
	for _, t := range texts {
		q.Add("q", t)
	}
	u.RawQuery = q.Encode()
	v, err := e.getJSON(ctx, u.String(), "google")
	if err != nil {
		return nil, err
	}
	translated, err := decodeGoogle(v, len(texts))
	if err != nil {
		return nil, err
	}
	// One empty/invalid result must not discard the other successful translations
	// in the same batch. The caller retries only the affected item separately.
	result := make([]resultItem, len(texts))
	for i, text := range texts {
		r, cleanErr := cleaned(text, translated[i], "Google gratuito")
		if cleanErr != nil {
			result[i] = resultItem{Service: "Google gratuito", Error: cleanErr.Error()}
			continue
		}
		result[i] = r
	}
	return result, nil
}

// googleSingle retries a problematic batch item through Google's single-text
// response format. This is a compatibility retry, not a way to bypass quotas.
func (e *engine) googleSingle(ctx context.Context, text, lang string) (resultItem, error) {
	u, err := url.Parse(e.googleURL)
	if err != nil {
		return resultItem{}, err
	}
	path := strings.TrimSuffix(u.Path, "/t") + "/single"
	if path == u.Path {
		path = "/translate_a/single"
	}
	u.Path = path
	q := u.Query()
	q.Del("q")
	q.Set("client", "gtx")
	q.Set("sl", lang)
	q.Set("tl", "pt")
	q.Set("dt", "t")
	q.Set("q", text)
	u.RawQuery = q.Encode()
	v, err := e.getJSON(ctx, u.String(), "google")
	if err != nil {
		return resultItem{}, err
	}
	translated, err := decodeGoogleSingle(v)
	if err != nil {
		return resultItem{}, err
	}
	return cleaned(text, translated, "Google gratuito (tentativa individual)")
}

func decodeGoogleSingle(raw any) (string, error) {
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		return "", errors.New("Google devolveu resposta individual vazia")
	}
	if s, ok := arr[0].(string); ok {
		if strings.TrimSpace(s) == "" {
			return "", errors.New("Google devolveu resposta individual vazia")
		}
		return s, nil
	}
	segments, ok := arr[0].([]any)
	if !ok || len(segments) == 0 {
		return "", errors.New("formato individual do Google inesperado")
	}
	// Some lightweight endpoints return ["translated", "source"].
	if first, ok := segments[0].(string); ok {
		if strings.TrimSpace(first) == "" {
			return "", errors.New("Google devolveu resposta individual vazia")
		}
		return first, nil
	}
	var b strings.Builder
	for _, segment := range segments {
		if pair, ok := segment.([]any); ok && len(pair) > 0 {
			if part, ok := pair[0].(string); ok {
				b.WriteString(part)
			}
		}
	}
	if strings.TrimSpace(b.String()) == "" {
		return "", errors.New("Google devolveu resposta individual vazia")
	}
	return b.String(), nil
}
func (e *engine) memory(ctx context.Context, text, lang string) (resultItem, error) {
	if lang == "auto" {
		lang = guessLang(text)
	}
	if lang == "pt" {
		return resultItem{Text: text, Quality: "original-em-portugues", Service: "Original"}, nil
	}
	u, err := url.Parse(e.memoryURL)
	if err != nil {
		return resultItem{}, err
	}
	q := u.Query()
	q.Set("q", text)
	q.Set("langpair", lang+"|pt")
	u.RawQuery = q.Encode()
	v, err := e.getJSON(ctx, u.String(), "memory")
	if err != nil {
		return resultItem{}, err
	}
	obj, ok := v.(map[string]any)
	if !ok {
		return resultItem{}, errors.New("MyMemory devolveu formato inválido")
	}
	if s, ok := obj["responseStatus"].(float64); ok && s != 200 {
		if s == 429 || s == 403 {
			e.markLimit("memory", 2*time.Minute)
		}
		return resultItem{}, fmt.Errorf("MyMemory código %.0f", s)
	}
	data, ok := obj["responseData"].(map[string]any)
	if !ok {
		return resultItem{}, errors.New("MyMemory sem tradução")
	}
	txt, ok := data["translatedText"].(string)
	if !ok || txt == "" {
		return resultItem{}, errors.New("MyMemory devolveu texto vazio")
	}
	up := strings.ToUpper(txt)
	if strings.Contains(up, "MYMEMORY WARNING") || strings.Contains(up, "USAGE LIMIT") || strings.Contains(up, "QUERY LENGTH LIMIT") {
		e.markLimit("memory", 2*time.Minute)
		return resultItem{}, errors.New("MyMemory atingiu o limite gratuito")
	}
	return cleaned(text, txt, "MyMemory")
}
func guessLang(s string) string {
	for _, r := range s {
		switch {
		case r >= 0x3040 && r <= 0x30ff:
			return "ja"
		case r >= 0xac00 && r <= 0xd7af:
			return "ko"
		case r >= 0x4e00 && r <= 0x9fff:
			return "zh"
		case r >= 0x0400 && r <= 0x052f:
			return "ru"
		case r >= 0x0600 && r <= 0x06ff:
			return "ar"
		case r >= 0x0900 && r <= 0x097f:
			return "hi"
		}
	}
	lower := " " + strings.ToLower(s) + " "
	for _, x := range []string{" não ", " você ", " obrigado ", " obrigada ", " estou ", " agora ", " também ", " minha ", " vamos "} {
		if strings.Contains(lower, x) {
			return "pt"
		}
	}
	return "en"
}

// translateEach keeps the batch optimization but emits an item as soon as it is ready.
// In particular, MyMemory fallback streams each item individually instead of holding
// the entire batch until the final request has completed.
func shouldRetryGoogleIndividually(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	// Only retry when the batch payload/shape itself looks malformed or empty.
	// HTTP failures such as 429/503 and network errors should go straight to fallback.
	return strings.Contains(s, "resposta") || strings.Contains(s, "inesperada") || strings.Contains(s, "retornou") || strings.Contains(s, "respondeu com dados inválidos")
}

func (e *engine) translateEach(ctx context.Context, texts []string, lang string, emit func(int, resultItem) bool, phase func(string) bool) {
	if lang == "pt" {
		for i, t := range texts {
			if !emit(i, resultItem{Text: t, Quality: "original-em-portugues", Service: "Original"}) {
				return
			}
		}
		return
	}
	if !phase("Consultando Google Tradutor…") {
		return
	}
	googleResults, batchErr := e.google(ctx, texts, lang)
	if batchErr == nil {
		allGood := true
		for _, item := range googleResults {
			if item.Error != "" || item.Text == "" {
				allGood = false
				break
			}
		}
		if allGood {
			for i, item := range googleResults {
				if !emit(i, item) {
					return
				}
			}
			return
		}
	}

	// Retry only affected items individually when the batch response was malformed
	// or contained an empty translation. If Google is rate-limiting or offline,
	// skip this step and go directly to the secondary provider.
	if batchErr == nil || shouldRetryGoogleIndividually(batchErr) {
		if !phase("Uma resposta do Google veio vazia; conferindo somente os trechos afetados…") {
			return
		}
		for i, t := range texts {
			if ctx.Err() != nil {
				return
			}
			if batchErr == nil && googleResults[i].Error == "" && googleResults[i].Text != "" {
				if !emit(i, googleResults[i]) {
					return
				}
				continue
			}
			item, singleErr := e.googleSingle(ctx, t, lang)
			if singleErr == nil {
				if !emit(i, item) {
					return
				}
				continue
			}
			if !e.fallbackMemory(ctx, i, t, lang, batchErr, singleErr, emit) {
				return
			}
		}
		return
	}

	if !phase("Google indisponível ou limitado; consultando o serviço secundário…") {
		return
	}
	for i, t := range texts {
		if ctx.Err() != nil {
			return
		}
		if guessLang(t) == "pt" && lang == "auto" {
			if !emit(i, resultItem{Text: t, Service: "Original", Quality: "original-em-portugues"}) {
				return
			}
			continue
		}
		if !e.fallbackMemory(ctx, i, t, lang, batchErr, nil, emit) {
			return
		}
	}
}

func (e *engine) fallbackMemory(ctx context.Context, index int, text, lang string, googleErr, singleErr error, emit func(int, resultItem) bool) bool {
	if d := e.cooldown("memory"); d > 0 {
		parts := []string{}
		if googleErr != nil {
			parts = append(parts, "Google: "+googleErr.Error())
		}
		if singleErr != nil {
			parts = append(parts, "Google individual: "+singleErr.Error())
		}
		parts = append(parts, "MyMemory: limite temporário ativo; aguarde o serviço liberar")
		return emit(index, resultItem{Error: strings.Join(parts, "; "), Service: "Serviços gratuitos"})
	}
	item, memErr := e.memory(ctx, text, lang)
	if memErr != nil {
		parts := []string{}
		if googleErr != nil {
			parts = append(parts, "Google: "+googleErr.Error())
		}
		if singleErr != nil {
			parts = append(parts, "Google individual: "+singleErr.Error())
		}
		parts = append(parts, "MyMemory: "+memErr.Error())
		item = resultItem{Error: strings.Join(parts, "; "), Service: "Serviços gratuitos"}
	}
	return emit(index, item)
}
func (e *engine) translate(ctx context.Context, texts []string, lang string) []resultItem {
	out := make([]resultItem, len(texts))
	e.translateEach(ctx, texts, lang, func(i int, item resultItem) bool { out[i] = item; return true }, func(string) bool { return true })
	return out
}
func validateTranslatePayload(r *http.Request) (translateRequest, string) {
	var payload translateRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, 65537))
	if err := dec.Decode(&payload); err != nil {
		return payload, "JSON inválido"
	}
	if len(payload.Texts) < 1 || len(payload.Texts) > 48 {
		return payload, "Envie entre 1 e 48 frases"
	}
	if payload.SourceLanguage == "" {
		payload.SourceLanguage = "auto"
	}
	switch payload.SourceLanguage {
	case "auto", "pt", "en", "ja", "es", "fr", "de", "zh", "ko":
	default:
		return payload, "Idioma inválido"
	}
	bytesTotal := 0
	for _, t := range payload.Texts {
		bytesTotal += len(t)
		if len(t) > 500 || strings.TrimSpace(t) == "" || !utf8.ValidString(t) {
			return payload, "Fragmento inválido ou maior que 500 bytes"
		}
	}
	if bytesTotal > 6500 {
		return payload, "Lote maior que 6500 bytes"
	}
	return payload, ""
}

// NDJSON flushes phase and individual translation events while a batch is in flight.
// It does not write the original TXT to disk and uses the exact same provider rules
// as /api/translate-batch.
type translationEvent struct {
	Type    string      `json:"type"`
	Index   int         `json:"index"`
	Result  *resultItem `json:"result,omitempty"`
	Message string      `json:"message,omitempty"`
}

func apiHandler(e *engine) http.Handler {
	public, _ := fs.Sub(embedded, "public")
	static := http.FileServer(http.FS(public))
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			http.Error(w, "Método inválido", 405)
			return
		}
		reply(w, 200, map[string]any{"ok": true, "version": version, "nodeRequired": false, "ollamaRequired": false, "persistentMemory": false})
	})
	mux.HandleFunc("/api/translate-batch", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			http.Error(w, "Método inválido", 405)
			return
		}
		payload, problem := validateTranslatePayload(r)
		if problem != "" {
			reply(w, 400, map[string]string{"error": problem})
			return
		}
		results := e.translate(r.Context(), payload.Texts, payload.SourceLanguage)
		success := 0
		for _, item := range results {
			if item.Text != "" {
				success++
			}
		}
		reply(w, 200, map[string]any{"results": results, "completed": success, "failed": len(results) - success})
	})
	mux.HandleFunc("/api/translate-stream", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			http.Error(w, "Método inválido", 405)
			return
		}
		payload, problem := validateTranslatePayload(r)
		if problem != "" {
			reply(w, 400, map[string]string{"error": problem})
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store, no-transform")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Accel-Buffering", "no")
		flusher, canFlush := w.(http.Flusher)
		encoder := json.NewEncoder(w)
		write := func(event translationEvent) bool {
			if r.Context().Err() != nil {
				return false
			}
			if encoder.Encode(event) != nil {
				return false
			}
			if canFlush {
				flusher.Flush()
			}
			return true
		}
		if !write(translationEvent{Type: "phase", Message: "Recebido. Iniciando a tradução deste lote…"}) {
			return
		}
		e.translateEach(r.Context(), payload.Texts, payload.SourceLanguage,
			func(i int, item resultItem) bool {
				return write(translationEvent{Type: "result", Index: i, Result: &item})
			},
			func(message string) bool { return write(translationEvent{Type: "phase", Message: message}) })
		write(translationEvent{Type: "done"})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" && r.Method != "HEAD" {
			http.Error(w, "Método inválido", 405)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.URL.Path == "/" {
			b, err := fs.ReadFile(public, "index.html")
			if err != nil {
				http.Error(w, "HTML não encontrado", 500)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write(b)
			return
		}
		static.ServeHTTP(w, r)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host != "localhost" && host != "127.0.0.1" {
			http.Error(w, "Host inválido", 403)
			return
		}
		if r.Method == "POST" {
			origin := r.Header.Get("Origin")
			if origin != "" {
				u, err := url.Parse(origin)
				if err != nil || u.Host != r.Host || u.Scheme != "http" {
					http.Error(w, "Origin inválido", 403)
					return
				}
			}
		}
		mux.ServeHTTP(w, r)
	})
}
func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func listen() (net.Listener, error) {
	for p := 4173; p < 4220; p++ {
		l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			return l, nil
		}
	}
	return nil, errors.New("não foi possível abrir uma porta local")
}
func openBrowser(address string) {
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", address).Start()
	case "darwin":
		exec.Command("open", address).Start()
	default:
		exec.Command("xdg-open", address).Start()
	}
}
func main() {
	l, err := listen()
	if err != nil {
		log.Fatal(err)
	}
	address := "http://" + l.Addr().String()
	fmt.Println("Guardatexto 3.4.7 pronto:", address)
	fmt.Println("Feche esta janela ao terminar.")
	go func() { time.Sleep(400 * time.Millisecond); openBrowser(address) }()
	e := newEngine("https://translate.googleapis.com/translate_a/t", "https://api.mymemory.translated.net/get")
	if err := http.Serve(l, apiHandler(e)); err != nil {
		log.Fatal(err)
	}
	os.Exit(0)
}
