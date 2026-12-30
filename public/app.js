'use strict';
(() => {
const $=id=>document.getElementById(id);
const Core=window.GuardatextoCore, Turbo=window.GuardatextoTurbo, Codec=window.GuardatextoEncoding, Accents=window.GuardatextoAccents, JSONSupport=window.GuardatextoJSON;
const format=n=>Number(n).toLocaleString('pt-BR');
const state={file:null,fileKind:'txt',source:null,decoded:null,plan:null,jsonPlan:null,units:[],owners:[],unique:[],results:[],origin:[],output:null,busy:false,abort:null,done:0,warnings:0,start:0,batches:0,batchDone:0,provider:'—',shown:0,linesForUnit:[],cardMap:new Map(),accentMode:'keep',sourceLanguage:'auto',customTokens:[],downloadName:null,queueRunning:false};
function buttonLabel(label){$('translateButtonLabel').textContent=label;}
function accentMode(){return document.querySelector('input[name="accentMode"]:checked')?.value||'keep';}
function lockAccentMode(locked){$('accentChoice').disabled=locked;}
function notice(s,type='error'){$('alertBox').classList.remove('hidden');$('alertBox').textContent=s;$('alertBox').dataset.type=type;}
function cleanNotice(){$('alertBox').classList.add('hidden');$('alertBox').textContent='';}
function live(text,active){const el=$('livePill');el.classList.toggle('live',active);el.textContent='● '+text;}
function unitLocation(idx){const value=state.linesForUnit[idx];if(!value)return '';return state.fileKind==='json'?` · ${value}`:` · linha ${value}`;}
function display(){
 const all=state.units.length;let count=state.done;
 const pct=all?Math.round(count*100/all):0;
 $('progressPercent').textContent=pct+'%';$('progressBar').style.width=pct+'%';
 $('progressSummary').textContent=format(count)+' de '+format(all)+' partes concluídas';
 $('progressDetail').textContent=format(count)+' / '+format(all)+' partes';
 $('monitorCount').textContent=format(count);$('monitorRemaining').textContent=format(all-count);
 $('monitorWarnings').textContent=format(state.warnings);$('statTotal').textContent=format(all);
 $('statSaved').textContent=format(count);$('providerUsed').textContent=state.provider;
 $('statBatch').textContent=state.batches?format(state.batchDone)+' / '+format(state.batches):'—';
 const elapsed=state.start?Math.max(.1,(Date.now()-state.start)/1000):0;
 const rate=elapsed?count/elapsed:0;
 $('statRate').textContent=rate?format(Math.round(rate*60))+'/min':'—';
 $('statEta').textContent=rate&&all>count?Math.round((all-count)/rate)+' s':'—';
 $('statElapsed').textContent=elapsed?Math.round(elapsed)+' s':'—';
}
function clearFeed(){
 $('feed').replaceChildren();state.shown=0;state.cardMap.clear();
 $('nowCard').classList.remove('pending');
 $('nowTitle').textContent='Próximo texto';$('nowState').textContent='Aguardando arquivo';
 $('nowOriginal').textContent='A fala que estiver sendo processada aparecerá aqui.';
 $('nowTranslated').textContent='Aguardando…';
}
function current(idx,item=null){
 $('nowCard').classList.toggle('pending',!item);
 $('nowTitle').textContent=`Parte ${idx+1}`+unitLocation(idx);
 $('nowState').textContent=item?(item.service||'Recebida'):'TRADUZINDO…';
 $('nowOriginal').textContent=state.units[idx];
 $('nowTranslated').textContent=item?(item.text||item.error||'Não traduzido'):'Aguardando resposta do tradutor…';
}
function ensureCard(idx){
 if(state.cardMap.has(idx))return state.cardMap.get(idx);
 const el=document.createElement('article');el.className='feed-entry pending';el.dataset.index=String(idx);
 const head=document.createElement('div');head.className='feed-entry-head';
 const one=document.createElement('span');one.textContent=`Parte ${idx+1}`+unitLocation(idx);
 const service=document.createElement('span');service.className='service';service.textContent='Aguardando tradução…';head.append(one,service);
 const cells=document.createElement('div');cells.className='feed-cells';
 const left=document.createElement('div');left.textContent=state.units[idx];
 const right=document.createElement('div');right.textContent='Traduzindo…';
 cells.append(left,right);el.append(head,cells);
 if($('feed').querySelector('.empty'))$('feed').replaceChildren();
 const before=[...$('feed').children].find(node=>node.dataset.index!==undefined&&Number(node.dataset.index)>idx);
 if(before)$('feed').insertBefore(el,before);else $('feed').append(el);
 state.cardMap.set(idx,el);state.shown=state.cardMap.size;
 while($('feed').children.length>100){
  const old=$('feed').firstElementChild;
  for(const [key,value] of state.cardMap){if(value===old){state.cardMap.delete(key);break;}}
  old.remove();state.shown=state.cardMap.size;
 }
 $('feed').scrollTop=$('feed').scrollHeight;
 return el;
}
function pendingBatch(batch){
 // Show the actual source text before sending the request. Do not fill
 // the viewport with thousands of placeholders in large RPG Maker files.
 batch.slice(0,10).forEach(part=>ensureCard(part.index));
 if(batch.length)current(batch[0].index);
}
function feed(item,idx){
 const el=ensureCard(idx);el.classList.remove('pending');
 el.classList.toggle('warning',item.quality==='sem-alteracao'||!item.text);
 el.querySelector('.service').textContent=(item.service||'Não traduzido')+(item.quality==='sem-alteracao'?' · conferir':'');
 el.querySelector('.feed-cells>div:last-child').textContent=item.text||item.error||'Não traduzido';
 current(idx,item);$('feed').scrollTop=$('feed').scrollHeight;
}
function prepare(file){
 lockAccentMode(false);state.file=file;state.downloadName=null;state.fileKind=/\.json$/iu.test(file.name)?'json':'txt';state.jsonPlan=null;state.output=null;state.done=0;state.warnings=0;state.provider='—';state.start=0;state.batchDone=0;state.batches=0;
 state.plan=null;state.units=[];state.unique=[];state.owners=[];state.results=[];state.linesForUnit=[];
 $('validation').classList.add('hidden');cleanNotice();clearFeed();
 $('resultPanel').classList.remove('hidden');$('selectedFile').classList.remove('hidden');$('dropzone').classList.add('hidden');
 $('filename').textContent=file.name;
 $('selectedFile').querySelector('.selected-icon').textContent=state.fileKind==='json'?'JSON':'TXT';
 $('localStatus').textContent='Tradução online gratuita · TXT e JSON';
 $('localMessage').textContent='Somente os textos são enviados para tradução; chaves, estrutura e códigos do jogo ficam protegidos.';
 $('motorLed').classList.add('ready');
}
function selectedSourceLanguage(){return $('sourceLanguage')?.value||'auto';}
function buildJSONPlan(source){
 const jsonPlan=JSONSupport.makePlan(source,Core,Turbo,300,state.sourceLanguage,state.customTokens);
 const stats=jsonPlan.stats;
 return {jsonPlan,plan:{candidates:jsonPlan.candidates,stats:{markers:0,lines:stats.lines,translatableLines:stats.translatableLines,commands:stats.commands,fragments:stats.fragments}}};
}
async function select(file){
 if(!file || state.busy)return;
 if(window.GuardatextoImages?.isImage(file)){window.GuardatextoImages.choose(file);return;}
 if(!/\.(txt|text|json)$/iu.test(file.name)){notice('Escolha um arquivo .txt, .json ou use o painel de imagens');return;}
 if(file.size>12*1024*1024){notice('O arquivo ultrapassa 12 MB.');return;}
 prepare(file);
 state.sourceLanguage=selectedSourceLanguage();
 state.customTokens=($('customProtected')?.value||'').split(/\r?\n/u).map(x=>x.trim()).filter(Boolean);
 try{
  const bytes=new Uint8Array(await file.arrayBuffer());
  state.decoded=Codec.decode(bytes,'auto');
  if(state.fileKind==='json'){
   const source=state.decoded.text.replace(/^\uFEFF/u,'');
   const prepared=buildJSONPlan(source);
   state.jsonPlan=prepared.jsonPlan;state.plan=prepared.plan;
   state.unique=[...new Set(state.plan.candidates)];
   state.owners=[];state.units=[];state.linesForUnit=[];
   const firstPath=new Map();
   for(const value of state.jsonPlan.values){for(const piece of value.pieces){if(piece.type==='candidate'&&!firstPath.has(piece.text))firstPath.set(piece.text,value.pathLabel);}}
   for(const text of state.unique){const ids=[];for(const part of Turbo.splitUtf8(text,300)){
    ids.push(state.units.length);state.units.push(part);state.linesForUnit.push(firstPath.get(text)||null);
   }state.owners.push(ids);}
   $('fileMeta').textContent=`${format(bytes.length)} bytes · JSON válido · ${format(state.jsonPlan.stats.stringValues)} valores de texto · ${format(state.plan.candidates.length)} trechos traduzíveis`;
   $('countMarkers').textContent='—';
   $('countLines').textContent=format(state.jsonPlan.stats.lines);
   $('countCommands').textContent=format(state.jsonPlan.stats.commands);
   $('fileStatus').textContent='JSON identificado';
  }else{
   state.plan=Core.getPlan(state.decoded.text,true,state.sourceLanguage,state.customTokens);
   state.unique=[...new Set(state.plan.candidates)];
   state.owners=[];state.units=[];state.linesForUnit=[];
   const firstLine=new Map();
   for(const piece of state.plan.pieces){if(piece.type==='text'&&!firstLine.has(piece.text))firstLine.set(piece.text,piece.line);}
   for(const text of state.unique){const ids=[];for(const part of Turbo.splitUtf8(text,300)){
    ids.push(state.units.length);state.units.push(part);state.linesForUnit.push(firstLine.get(text)||null);
   }state.owners.push(ids);}
   $('fileMeta').textContent=`${format(bytes.length)} bytes · ${state.decoded.encoding} · ${format(state.plan.candidates.length)} diálogos`;
   $('countMarkers').textContent=format(state.plan.stats.markers);
   $('countLines').textContent=format(state.plan.stats.translatableLines);
   $('countCommands').textContent=format(state.plan.stats.commands);
   $('fileStatus').textContent='TXT identificado';
  }
  state.results=new Array(state.units.length).fill(null);
  if(!state.units.length){notice('Nenhum texto do idioma selecionado foi encontrado. Os comandos e os demais idiomas serão mantidos exatamente como no original.','info');}
  display();
  await translate();
 }catch(e){notice('Falha ao abrir '+(state.fileKind==='json'?'JSON':'TXT')+': '+e.message);buttonLabel('Escolher outro arquivo');state.plan=null;state.jsonPlan=null;}
}
const RPG_ESCAPE_RE=/\\(?:[A-Za-z]+(?:\[[^\]\r\n]*\])?|[{}.!|<>^$\\])/giu;
function escapeTokens(text){RPG_ESCAPE_RE.lastIndex=0;return [...text.matchAll(RPG_ESCAPE_RE)].map(m=>m[0]);}
function sameBackslashes(source,text){
 // Backslash + Japanese character (e.g. \と) may be literal source text.
 // Keep its quantity and preserve real RPG Maker escape tokens exactly.
 if((source.match(/\\/gu)||[]).length!==(text.match(/\\/gu)||[]).length)return false;
 const a=escapeTokens(source),b=escapeTokens(text);
 return a.length===b.length&&a.every((token,i)=>token===b[i]);
}
function validOutput(source,result){
 if(typeof result?.text!=='string'||!result.text.trim())throw new Error('Tradução vazia.');
 const text=result.text;
 if(/[\r\n\u2028\u2029]/u.test(text))throw new Error('Tradução contém quebra de linha inesperada.');
 if(!sameBackslashes(source,text))throw new Error('A tradução alterou uma barra invertida ou um comando RPG Maker protegido.');
 const adjusted=Accents.convert(text,state.accentMode);
 if(!adjusted.trim())throw new Error('O modo sem acentos resultou num trecho vazio.');
 return {...result,text:adjusted};
}
async function requestStream(batch){
 const response=await fetch('/api/translate-stream',{
  method:'POST',headers:{'Content-Type':'application/json'},signal:state.abort.signal,
  body:JSON.stringify({sourceLanguage:state.sourceLanguage==='auto'?'auto':state.sourceLanguage,texts:batch.map(x=>x.text)})
 });
 if(!response.ok){
  const data=await response.json().catch(()=>({error:'O servidor devolveu uma resposta inválida'}));
  throw new Error(data.error||'Falha HTTP '+response.status);
 }
 if(!response.body?.getReader)throw new Error('Este navegador não permite acompanhar a tradução por streaming.');
 const reader=response.body.getReader();const decoder=new TextDecoder('utf-8');
 let buffer='';let complete=false;let error=null;
 const received=new Set();
 function handle(raw){
  if(!raw.trim())return;
  let event;
  try{event=JSON.parse(raw)}catch{throw new Error('Resposta parcial inválida do servidor de tradução.');}
  if(event.type==='phase'){
    $('progressPhase').textContent=event.message||'Processando lote…';
  }else if(event.type==='result'){
    const j=event.index;
    if(!Number.isInteger(j)||j<0||j>=batch.length||received.has(j))throw new Error('O serviço devolveu uma posição de tradução inválida.');
    received.add(j);const idx=batch[j].index;const item=event.result||{};
    if(!item.text){error??=item.error||'Serviços indisponíveis';feed({error:item.error||'Não traduzido'},idx);return;}
    try{
      const good=validOutput(state.units[idx],item);
      state.results[idx]=good;state.done++;state.provider=good.service;
      if(good.quality==='sem-alteracao')state.warnings++;
      feed(good,idx);display();
    }catch(e){error??=e.message;feed({error:e.message},idx);}
  }else if(event.type==='done'){complete=true;}
 }
 try{
  for(;;){
   const {value,done}=await reader.read();
   if(done)break;
   buffer+=decoder.decode(value,{stream:true});
   let pos;
   while((pos=buffer.indexOf('\n'))!==-1){handle(buffer.slice(0,pos));buffer=buffer.slice(pos+1);}
  }
  buffer+=decoder.decode();if(buffer.trim())handle(buffer);
 }finally{reader.releaseLock();}
 if(!complete)throw new Error('A conexão de tradução terminou antes do fim do lote.');
 if(received.size!==batch.length)throw new Error(`Lote incompleto: ${received.size} de ${batch.length} respostas.`);
 if(error)throw new Error(error);
}
async function translate(){
 if(!state.plan||state.busy)return;
 state.accentMode=accentMode();lockAccentMode(true);
 state.abort=new AbortController();state.busy=true;state.output=null;state.done=0;state.warnings=0;state.start=Date.now();state.provider='—';
 state.results.fill(null);state.batchDone=0;state.batches=0;cleanNotice();clearFeed();
 buttonLabel('Cancelar tradução');live('TRADUZINDO',true);$('progressPhase').textContent='Traduzindo agora';display();
 try{
  const jobs=state.units.map((text,index)=>({text,index}));
  // Larger requests reduce network round-trips. Two workers overlap provider
  // latency while the server still spaces outbound calls to respect free limits.
  const batches=Turbo.batchUnits(jobs,48,6200);state.batches=batches.length;
  let nextBatch=0;
  const batchFailures=[];
  const worker=async()=>{
   while(true){
    if(state.abort.signal.aborted)throw new DOMException('Cancelado','AbortError');
    const batchIndex=nextBatch++;
    if(batchIndex>=batches.length)return;
    const batch=batches[batchIndex];
    pendingBatch(batch);
    try{
     await requestStream(batch);
    }catch(err){
     // A provider failure in one batch must not cancel the other batches.
     // Keep processing so the viewer can show every successful response.
     batchFailures.push({batchIndex,error:err});
    }finally{
     state.batchDone++;display();
    }
   }
  };
  const workerCount=Math.min(4,batches.length);
  const outcomes=await Promise.allSettled(Array.from({length:workerCount},()=>worker()));
  if(state.abort.signal.aborted)throw new DOMException('Cancelado','AbortError');
  const failedWorker=outcomes.find(x=>x.status==='rejected');
  if(failedWorker)throw failedWorker.reason;
  if(batchFailures.length){
   const missing=state.results.filter(r=>!r).length;
   throw new Error(`${format(missing)} trecho(s) não receberam tradução. As demais partes foram processadas e continuam visíveis. Primeiro erro: ${batchFailures[0].error.message}`);
  }
  if(state.results.some(r=>!r))throw new Error('Um ou mais fragmentos não foram traduzidos.');
  const mapped=new Map();state.unique.forEach((text,i)=>mapped.set(text,state.owners[i].map(id=>state.results[id].text).join('')));
  const ordered=state.plan.candidates.map(t=>mapped.get(t));
  let translated,check;
  if(state.fileKind==='json'){
   translated=JSONSupport.reassemble(state.jsonPlan,mapped);
   check=JSONSupport.audit(state.jsonPlan,translated);
   if(!check.ok)throw new Error('A revisão encontrou um problema na estrutura JSON: '+check.message);
  }else{
   translated=Core.reassemble(state.plan,ordered);
   check=Core.audit(state.plan,translated,true,ordered);
   if(!check.ok)throw new Error('A revisão encontrou um problema real na estrutura: '+check.checks.filter(c=>!c.ok).map(c=>c.name).join(', '));
  }
  let bytes;
  try{bytes=Codec.encode(translated,state.decoded.encoding,state.decoded.bom,'original')}
  catch(err){bytes=Codec.encode(translated,state.decoded.encoding,state.decoded.bom,'utf-8');notice('A tradução precisou ser exportada em UTF-8 porque a codificação original não comportava os caracteres. Confira a compatibilidade do seu jogo.','info')}
  state.output=new Blob([bytes],{type:'application/octet-stream'});
  $('validation').classList.remove('hidden');$('validation').textContent='✓ Estrutura conferida: '+check.checks.length+' verificações; '+format(state.plan.candidates.length)+' trechos '+(state.fileKind==='json'?'JSON':'TXT')+' preservados. '+(state.warnings?format(state.warnings)+' resposta(s) inalterada(s) para conferir.':'');
  $('progressPhase').textContent='Pronto para baixar';live('CONCLUÍDO',false);$('nowCard').classList.remove('pending');buttonLabel(state.fileKind==='json'?'Baixar JSON traduzido':'Baixar TXT traduzido');
 }catch(e){
  if(e.name==='AbortError'){notice('Tradução cancelada. A próxima tentativa começará do zero.','info');$('progressPhase').textContent='Cancelado';live('CANCELADO',false);}
  else {notice('Não foi possível terminar a tradução: '+e.message,'error');$('progressPhase').textContent='Não concluído';live('SERVIÇOS INDISPONÍVEIS',false);}
  buttonLabel('Tentar novamente do zero');
 }finally {state.busy=false;state.abort=null;if(!state.output)lockAccentMode(false);display();}
}
function save(){if(!state.output)return;const href=URL.createObjectURL(state.output),a=document.createElement('a');a.href=href;a.download=state.downloadName||state.file?.name||'traduzido.txt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),15000);}
function crc32(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
async function makeZip(items){
 const enc=new TextEncoder(),locals=[],centrals=[];let offset=0;
 const u16=(v)=>[v&255,(v>>>8)&255],u32=(v)=>[v&255,(v>>>8)&255,(v>>>16)&255,(v>>>24)&255];
 for(const item of items){const name=enc.encode(item.name),data=new Uint8Array(await item.blob.arrayBuffer()),crc=crc32(data);
  const local=new Uint8Array([...u32(0x04034b50),...u16(20),...u16(0x0800),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...name,...data]);
  locals.push(local);
  const central=new Uint8Array([...u32(0x02014b50),...u16(20),...u16(20),...u16(0x0800),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset),...name]);
  centrals.push(central);offset+=local.length;
 }
 const centralSize=centrals.reduce((n,x)=>n+x.length,0),end=new Uint8Array([...u32(0x06054b50),...u16(0),...u16(0),...u16(items.length),...u16(items.length),...u32(centralSize),...u32(offset),...u16(0)]);
 return new Blob([...locals,...centrals,end],{type:'application/zip'});
}
async function processFiles(fileList){
 const files=[...fileList];if(!files.length)return;
 if(files.length>20){notice('O limite é de 20 arquivos por operação. Selecione no máximo 20.');return;}
 const invalid=files.filter(f=>! /\.(txt|text|json)$/iu.test(f.name)||f.size>12*1024*1024);
 if(invalid.length){notice('Todos os arquivos devem ser TXT/JSON e ter no máximo 12 MB. Arquivos inválidos: '+invalid.map(f=>f.name).join(', '));return;}
 if(files.length===1){await select(files[0]);return;}
 state.queueRunning=true;state.downloadName=null;const outputs=[];const summary=$('multiFileSummary');summary.classList.remove('hidden');summary.textContent=`Fila: 0/${files.length} arquivos concluídos`;
 $('fileStatus').textContent='Fila de arquivos';buttonLabel('Processando fila…');
 for(let i=0;i<files.length;i++){
  summary.textContent=`Traduzindo arquivo ${i+1}/${files.length}: ${files[i].name}`;
  await select(files[i]);
  if(!state.output){state.queueRunning=false;buttonLabel('Tentar novamente');notice(`A fila foi interrompida em ${files[i].name}. Esse arquivo não foi concluído; os anteriores não serão empacotados como se a fila estivesse completa.`);return;}
  outputs.push({name:files[i].name,blob:state.output});
 }
 state.output=await makeZip(outputs);state.downloadName='Guardatexto_traduzidos.zip';state.queueRunning=false;
 summary.textContent=`Concluído: ${outputs.length} arquivos traduzidos e reunidos em um ZIP.`;
 $('progressPhase').textContent='Todos os arquivos concluídos';live('CONCLUÍDO',false);buttonLabel('Baixar ZIP com '+outputs.length+' arquivos');
}
function setup(){
 const fileInput=$('fileInput');fileInput.accept='.txt,.text,.json,text/plain,application/json';fileInput.multiple=true;
 $('sourceLanguage')?.addEventListener('change',()=>{if(state.file&&!state.busy&&!state.output){notice('A seleção de idioma será aplicada ao próximo processamento.','info');}});
 $('translateButton').addEventListener('click',()=>{
  if(state.busy){state.abort?.abort();return;}if(state.output){save();return;}fileInput.value='';fileInput.click();
 });
 fileInput.addEventListener('change',e=>processFiles(e.target.files));
 $('dropzone').addEventListener('click',()=>{if(!state.busy&&!state.queueRunning){fileInput.value='';fileInput.click();}});
 $('selectedFile').addEventListener('click',()=>{if(!state.busy&&!state.queueRunning){fileInput.value='';fileInput.click();}});
 for(const node of [document,$('dropzone')]){
  node.addEventListener('dragover',e=>{e.preventDefault();if(node===$('dropzone'))node.classList.add('dragover');});
  node.addEventListener('dragleave',()=>node.classList.remove('dragover'));
  node.addEventListener('drop',e=>{e.preventDefault();node.classList.remove('dragover');if(node!==document)e.stopPropagation();if(!state.busy&&!state.queueRunning)processFiles(e.dataTransfer?.files||[]);});
 }
 setInterval(()=>{if(state.busy)display();},1000);buttonLabel('Selecionar até 20 arquivos e traduzir');display();
}

setup();
})();
