<img width="100%" src="./guardatexto.svg" alt="Guardatexto • Tradutor de RPG Maker para Windows x64">

<p align="center"><a href="https://github.com/UnitJ47/Guardatexto/releases/download/v3.4.7/Guardatexto.exe"><strong>↓ Baixar Guardatexto 3.4.7 para Windows</strong></a>　 · 　<a href="https://github.com/UnitJ47/Guardatexto/releases/tag/v3.4.7">Notas da versão</a>　 · 　<a href="https://github.com/UnitJ47">UnitJ47</a></p>

**Traduza diálogos de RPG Maker para português brasileiro sem perder os comandos no meio da fala.** O Guardatexto é um aplicativo para Windows x64 que abre uma interface no navegador.

### Primeira tradução

1. Baixe o executável para Windows e abra `Guardatexto.exe`. Mantenha a janela do programa aberta enquanto usa a interface.
2. Faça uma cópia dos arquivos do seu projeto. Para experimentar antes, use o [TXT de exemplo](./tests/demo.txt).
3. Antes de enviar os arquivos, escolha o idioma de origem e se quer manter os acentos. Em **Mais proteções**, informe nomes ou termos que devem ficar intactos, um por linha.
4. Arraste até **20 arquivos TXT ou JSON** de até 12 MB cada. Aguarde a tradução, salve e revise a saída. Um arquivo mantém o nome original. Em lote, o programa reúne os resultados em um ZIP.
5. Teste as falas dentro do jogo antes de substituir os originais. Confira principalmente nomes de itens, valores usados por plugins e frases que podem ultrapassar a caixa de diálogo.

### O que muda em uma fala?

| Arquivo | Exemplo ilustrativo |
| --- | --- |
| Original | `\C[6]\N[1]\C[0], the last boat leaves at dawn.` |
| Em português | `\C[6]\N[1]\C[0], o último barco parte ao amanhecer.` |

O trecho entre os comandos pode mudar de tamanho. O jogo continua responsável por mostrar o nome do personagem e aplicar a cor.

| Entrada | Como funciona |
| --- | --- |
| TXT | Separa falas de códigos, marcadores e quebras de linha. |
| JSON | Trabalha com os valores de texto e conserva as chaves e a estrutura. |
| Imagem | Reconhece texto com Tesseract.js e redesenha a tradução. Funciona melhor em fundos lisos. Imagens animadas usam apenas um quadro. |

> **Privacidade** · A interface roda no computador. A tradução envia trechos de texto para serviços online, como Google e MyMemory, sujeitos a limites de uso. O OCR baixa modelos e processa as imagens localmente. Evite enviar material confidencial.

**Limites da versão 3.4.7** · Para russo, selecione **Qualquer idioma**. A opção específica de russo aparece na interface, mas o serviço local rejeita esse filtro. Os filtros usam os alfabetos como referência e podem confundir idiomas que compartilham a mesma escrita.

### Rodar a partir do código

Com Go 1.22 ou posterior, abra a pasta do projeto e execute `go run .`. Para gerar o executável no Windows, use `go build -trimpath -o Guardatexto.exe .`.

<details>
<summary><b>Testes de estrutura, imagens e serviço local</b></summary>

Use Go e Node.js para executar os testes na raiz do repositório.

```sh
go test ./...
go vet ./...
node tests/txt-structure.test.cjs tests/demo.txt
node tests/json-support.test.cjs
node tests/image-support.test.cjs
```

</details>

Encontrou uma fala quebrada? [Abra uma issue](https://github.com/UnitJ47/Guardatexto/issues) com um exemplo curto e fictício, o resultado esperado e o que apareceu na tela. Evite anexar o jogo ou dados pessoais.
