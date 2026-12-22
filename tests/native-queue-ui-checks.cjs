const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

const action='Codex 대화 설정으로 보내기';
const confirmation='원래 Codex 대화에서 실행할까요?';
const labels={submitting:'Codex 접수 중',queued:'Codex 원본 대화에 접수',uncertain:'Codex 접수 확인 중'};
function fixtureRows(){
  const base={mode:'plan',createdAt:new Date().toISOString(),status:'queued',attachments:[],owner:'synthetic-queue'};
  return [
    {text:'보내기를 누른 요청',waitingForWriter:true,nativeQueueAvailable:true,autoDeliverToCodex:true},
    {text:'외부 전달 불가 요청',waitingForWriter:true,nativeQueueAvailable:false,autoDeliverToCodex:true},
    {text:'보통의 대기 요청'},
    {text:'이미 취소한 추가 지시',status:'cancelled'},
    {text:'이미 보낸 추가 지시',status:'sent'},
    ...Object.keys(labels).map(state=>({text:'이미 시작된 요청 '+state,waitingForWriter:true,nativeQueueAvailable:true,nativeDelivery:state}))
  ].map(row=>({...base,...row,id:randomUUID()}));
}

async function verify(page,selector,rows,calls,clearCalls,sessionId,role){
  const row=item=>page.locator(selector).filter({has:page.getByText(item.text,{exact:true})});
  const target=row(rows[0]);
  await target.getByText('같은 Codex 대화에 전달 중',{exact:true}).waitFor();
  await target.getByText('원래 Codex 대화의 모델과 작업 권한을 적용합니다.',{exact:true}).waitFor();
  await row(rows[1]).getByText('Codex에서 원래 대화 사용 중',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:action,exact:true}).count(),0);
  assert.equal(await page.getByRole(role,{name:confirmation,exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:/지금 분기해 실행|지금 전달 재개/}).count(),0);
  for(const item of rows.slice(1)){
    const other=row(item);
    if(item.status==='sent'||item.status==='cancelled'){
      assert.equal(await other.count(),0,item.text);
      continue;
    }
    await other.getByText(item.text,{exact:true}).waitFor();
    assert.equal(await other.getByRole('button',{name:action,exact:true}).count(),0,item.text);
    assert.equal(await other.getByRole('button',{name:'이 기기의 대기 해제',exact:true}).count(),item.nativeDelivery==='uncertain'?1:0);
    if(item.nativeDelivery){
      await other.getByText(labels[item.nativeDelivery],{exact:true}).waitFor();
      assert.equal(await other.getByRole('button',{name:/지금 전달 재개|대기 지시 다시 시작/}).count(),0);
    }
  }
  assert.deepEqual(await calls(),[],'화면에서 추가 전달 호출을 하지 않아야 합니다.');

  const uncertain=rows.find(item=>item.nativeDelivery==='uncertain');
  const clear=row(uncertain).getByRole('button',{name:'이 기기의 대기 해제',exact:true});
  const clearDialog=page.getByRole(role,{name:'이 기기에서 대기를 해제할까요?',exact:true});
  assert.deepEqual(await clearCalls(),[]);
  await clear.click();
  await clearDialog.waitFor();
  await clearDialog.getByRole('button',{name:'취소',exact:true}).click();
  await clearDialog.waitFor({state:'hidden'});
  assert.deepEqual(await clearCalls(),[],'취소하면 로컬 대기 상태를 보존합니다.');
  await clear.click();
  await clearDialog.getByRole('button',{name:'이 기기의 대기 해제',exact:true}).click();
  await clearDialog.waitFor({state:'hidden'});
  await row(uncertain).waitFor({state:'detached'});
  assert.equal(await clear.count(),0);
  assert.deepEqual(await clearCalls(),[[sessionId,uncertain.id]]);
  assert.deepEqual(await calls(),[],'로컬 대기를 해제해도 원본에는 추가 제출하지 않습니다.');
}

async function desktop(app,page,session){
  const rows=fixtureRows();
  const actual=await page.evaluate(()=>window.flowrium.bootstrap());
  const view=actual.sessions.find(s=>s.id===session.id);
  await app.evaluate(({app,ipcMain,BrowserWindow},{view,rows})=>{
    const win=BrowserWindow.getAllWindows()[0];
    globalThis.__nativeQueueUiCalls=[];
    globalThis.__clearQueueUiCalls=[];
    view.queuedMessages=rows;
    const req=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
    const {Store}=req('./electron/store.cjs'),snapshot=Store.prototype.snapshot;
    Store.prototype.snapshot=function(){
      const result=snapshot.call(this),selected=result.sessions.find(s=>s.id===view.id);
      if(selected)selected.queuedMessages=rows;
      return result;
    };
    const publish=()=>win.webContents.send('flowrium:event',{type:'session',sessionId:view.id,session:view});
    ipcMain.removeHandler('flowrium:sendQueuedToCodex');
    ipcMain.handle('flowrium:sendQueuedToCodex',(_,sessionId,queueId)=>globalThis.__nativeQueueUiCalls.push([sessionId,queueId]));
    ipcMain.removeHandler('flowrium:clearUnconfirmedCodexQueue');
    ipcMain.handle('flowrium:clearUnconfirmedCodexQueue',(_,sessionId,queueId)=>{
      globalThis.__clearQueueUiCalls.push([sessionId,queueId]);
      const item=rows.find(q=>q.id===queueId);
      Object.assign(item,{status:'cancelled',nativeCleared:true,nativeDelivery:undefined});
      publish();
      return structuredClone(item);
    });
    publish();
  },{view,rows});
  await verify(page,'.chat-queue-panel > div',rows,()=>app.evaluate(()=>globalThis.__nativeQueueUiCalls),()=>app.evaluate(()=>globalThis.__clearQueueUiCalls),session.id,'dialog');
  console.log('데스크톱 자동 전달과 원본 설정 안내 / 확인 버튼 없음 / 불확실한 접수의 대기 정리 통과');
}

async function mobile(page,handlers,session){
  const rows=fixtureRows(),calls=[],clearCalls=[];
  const previousList=handlers.get('listQueuedMessages');
  const previousSend=handlers.get('sendQueuedToCodex');
  const previousClear=handlers.get('clearUnconfirmedCodexQueue');
  handlers.set('listQueuedMessages',id=>id===session.id?rows:previousList(id));
  handlers.set('sendQueuedToCodex',(sid,qid)=>calls.push([sid,qid]));
  handlers.set('clearUnconfirmedCodexQueue',(sid,qid)=>{
    clearCalls.push([sid,qid]);
    const item=rows.find(q=>q.id===qid);
    Object.assign(item,{status:'cancelled',nativeCleared:true,nativeDelivery:undefined});
    return structuredClone(item);
  });
  try{
    await verify(page,'.queue-line',rows,()=>calls,()=>clearCalls,session.id,'alertdialog');
    console.log('모바일 자동 전달과 원본 설정 안내 / 확인 버튼 없음 / 불확실한 접수의 대기 정리 통과');
  }finally{
    handlers.set('listQueuedMessages',previousList);
    if(previousSend)handlers.set('sendQueuedToCodex',previousSend);else handlers.delete('sendQueuedToCodex');
    if(previousClear)handlers.set('clearUnconfirmedCodexQueue',previousClear);else handlers.delete('clearUnconfirmedCodexQueue');
  }
}
module.exports={desktop,mobile};
