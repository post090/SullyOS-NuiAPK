use serde::{Deserialize,Serialize};
use std::{collections::VecDeque,fs,path::PathBuf,sync::{Arc,Mutex},time::{Duration,SystemTime,UNIX_EPOCH}};
use tokio::{io::AsyncReadExt,net::windows::named_pipe::{NamedPipeServer,ServerOptions},time::timeout};
use tauri::{State,WebviewWindow,Manager};
use uuid::Uuid;
use crate::{guard,Shell};

#[derive(Deserialize,Serialize)]
#[serde(deny_unknown_fields)]
pub struct Pulse {
    event:String,
    session:String,
    turn:Option<String>,
    at:u64,
}
impl Pulse{
    fn valid(&self,now:u64)->bool {
        let alias=|s:&str|s.len()==24&&s.bytes().all(|b|b.is_ascii_hexdigit());
        matches!(self.event.as_str(),"start"|"permission"|"stop"|"cancel")&&alias(&self.session)&&
            self.turn.as_deref().is_none_or(alias)&&self.at<=now+2000&&now.saturating_sub(self.at)<60000
    }
}
#[derive(Default,Serialize)]
pub struct Batch{
    pulses:VecDeque<Pulse>,
    lost:bool,
}
impl Batch{
    fn push(&mut self,event:Pulse){
        if self.pulses.len()==128{
            self.pulses.pop_front();
            self.lost=true;
        }
        self.pulses.push_back(event);
    }
}
type Queue=Arc<Mutex<Option<Batch>>>;
pub struct Listener{
    path:PathBuf,
    task:tauri::async_runtime::JoinHandle<()>,
    events:Queue,
}
impl Drop for Listener{
    fn drop(&mut self){
        self.task.abort();
        let _=fs::remove_file(&self.path);
    }
}

async fn receive(mut connection:NamedPipeServer,queue:Queue) {
    let mut bytes=Vec::with_capacity(256);
    let mut limited=(&mut connection).take(513);
    let Ok(Ok(n))=timeout(Duration::from_millis(500),limited.read_to_end(&mut bytes)).await else{return};
    if n>512{return;}
    let Ok(event)=serde_json::from_slice::<Pulse>(&bytes)else{return};
    let now=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    if !event.valid(now){return;}
    if let Some(batch)=queue.lock().unwrap().as_mut(){batch.push(event);};
}
fn server(path:&str,first:bool)->std::io::Result<NamedPipeServer>{
    ServerOptions::new().access_outbound(false).reject_remote_clients(true).first_pipe_instance(first).create(path)
}
fn listen(dir:PathBuf)->std::io::Result<Listener>{
    let salt=Uuid::new_v4().simple().to_string();
    let address=format!(r"\\.\pipe\sully-status-{}",salt);
    fs::create_dir_all(&dir)?;
    let path=dir.join("listen");
    let mut pipe=server(&address,true)?;
    fs::write(&path,salt)?;
    let events=Arc::new(Mutex::new(Some(Batch::default())));
    let queue=events.clone();
    let task=tauri::async_runtime::spawn(async move {
        while pipe.connect().await.is_ok(){
            let Ok(next)=server(&address,false)else{break;};
            tauri::async_runtime::spawn(receive(pipe,queue.clone()));
            pipe=next;
        }
        *queue.lock().unwrap()=None;
    });
    Ok(Listener{path,events,task})
}

#[tauri::command]
pub async fn status_events(window:WebviewWindow,state:State<'_,Shell>,proof:String,enable:Option<bool>)->Result<Batch,&'static str>{
    guard(&window,&state,&proof)?;
    let mut slot=state.status.lock().unwrap();
    if enable==Some(false){*slot=None;return Ok(Batch::default());}
    if enable==Some(true)&&slot.is_none(){
        let dir=window.path().app_local_data_dir().map_err(|_|"directory")?;
        *slot=Some(listen(dir).map_err(|_|"pipe")?);
    }
    let Some(listener)=slot.as_ref()else{return Err("disabled");};
    let mut queue=listener.events.lock().unwrap();
    Ok(std::mem::take(queue.as_mut().ok_or("pipe")?))
}
#[tauri::command]
pub fn hook_preview(window:WebviewWindow,state:State<'_,Shell>,proof:String)->Result<String,&'static str>{
    guard(&window,&state,&proof)?;
    let file=window.path().resource_dir().map_err(|_|"directory")?.join("sully-status.exe");
    let path=file.to_str().ok_or("path")?;
    if !file.is_file()||path.contains(['"','\n','\r']){return Err("file");}
    let command=format!("\"{}\"",path);
    let mut hooks=serde_json::Map::new();
    for event in ["UserPromptSubmit","PermissionRequest","Stop","Interrupt"]{
        hooks.insert(event.into(),serde_json::json!([{"hooks":[{"type":"command","command":command,"timeout":2}]}]));
    }
    serde_json::to_string_pretty(&serde_json::json!({"hooks":hooks})).map_err(|_|"format")
}

#[cfg(test)]
mod tests{
    use super::*;

    #[test]
    fn overflow_is_visible_only_in_the_affected_batch(){
        let mut batch=Batch::default();
        for at in 0..129{
            batch.push(Pulse{event:"start".into(),session:"a".repeat(24),turn:None,at});
        }
        let result=std::mem::take(&mut batch);
        assert!(result.lost);
        assert_eq!(result.pulses.len(),128);
        assert_eq!(result.pulses[0].at,1);
        assert!(!batch.lost);
        assert!(batch.pulses.is_empty());
    }
}
