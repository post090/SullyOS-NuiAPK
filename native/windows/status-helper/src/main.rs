#![cfg_attr(not(debug_assertions), windows_subsystem="windows")]

use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
use std::{env,fs,io::{self,Read,Write},path::PathBuf,time::{SystemTime,UNIX_EPOCH}};

#[derive(Deserialize)]
struct Input {
    hook_event_name:String,
    session_id:String,
    turn_id:Option<String>,
    agent_id:Option<String>,
}
#[derive(Serialize)]
struct Pulse {
    event:&'static str,
    session:String,
    turn:Option<String>,
    at:u64,
}
fn encode(source:Input,salt:&str,at:u64)->Option<Pulse>{
    if source.session_id.trim().is_empty() || source.agent_id.is_some(){return None;}
    let event=match source.hook_event_name.as_str(){
        "UserPromptSubmit"=>"start",
        "PermissionRequest"=>"permission",
        "Stop"=>"stop",
        "Interrupt"=>"cancel",
        _=>return None,
    };
    let pseudonym=|value:&str|{
        let mut hash=Sha256::new();
        hash.update(salt.as_bytes());
        hash.update(value.as_bytes());
        format!("{:x}",hash.finalize())[..24].to_string()
    };
    let turn=source.turn_id.as_deref().filter(|id|!id.trim().is_empty()).map(pseudonym);
    Some(Pulse{event,session:pseudonym(&source.session_id),turn,at})
}
fn deliver()->Option<()>{
    let file=PathBuf::from(env::var_os("LOCALAPPDATA")?).join(env!("SULLY_DESKTOP_ID")).join("listen");
    let salt=fs::read_to_string(file).ok()?;
    if salt.len()!=32||!salt.bytes().all(|x|x.is_ascii_hexdigit()){return None;}
    let at=SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    let source:Input=serde_json::from_reader(io::stdin().lock().take(2*1024*1024)).ok()?;
    let payload=serde_json::to_vec(&encode(source,&salt,at)?).ok()?;
    let name=format!(r"\\.\pipe\sully-status-{}",salt);
    for _ in 0..3{
        match fs::OpenOptions::new().write(true).open(&name) {
            Ok(mut pipe)=>return pipe.write_all(&payload).ok(),
            Err(e) if e.raw_os_error()==Some(231)=>std::thread::sleep(std::time::Duration::from_millis(8)),
            Err(_)=>return None,
        }
    }
    None
}
fn main(){let _=deliver();}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn keeps_only_supported_main_turn_events(){
        for (name,event) in [("UserPromptSubmit","start"),("PermissionRequest","permission"),("Stop","stop"),("Interrupt","cancel")]{
            let input=|agent|Input{hook_event_name:name.into(),session_id:"a".into(),turn_id:Some(" ".into()),agent_id:agent};
            let pulse=encode(input(None),"salt",1).unwrap();
            assert_eq!(pulse.event,event);
            assert!(pulse.turn.is_none());
            assert!(encode(input(Some("other".into())),"salt",1).is_none());
        }
    }
    #[test]
    fn only_pseudonymous_events(){
        let line=r#"{"hook_event_name":"Stop","session_id":"real-session","turn_id":"real-turn",
            "transcript_path":"do-not-open","prompt":"never-forward","last_assistant_message":"redacted-text","tool_input":{"command":"secret"}} "#;
        let render=|key|serde_json::to_string(&encode(serde_json::from_str(line).unwrap(),key,12).unwrap()).unwrap();
        let wire=render("one");
        assert_eq!(wire,render("one"));assert_ne!(wire,render("two"));
        assert!(wire.contains("stop"));
        for secret in ["prompt","never-forward","redacted-text","secret","do-not-open","real-session","real-turn"]{
            assert!(!wire.contains(secret));
        }
        let unknown=serde_json::from_str(&line.replace("Stop","PreToolUse")).unwrap();
        assert!(encode(unknown,"key",1).is_none());
    }
}
