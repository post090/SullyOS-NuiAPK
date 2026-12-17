#![cfg_attr(not(debug_assertions), windows_subsystem="windows")]

mod layout;
mod status;

use std::sync::Mutex;
use tauri::{
    menu::{Menu,MenuItem},tray::{MouseButton,MouseButtonState,TrayIconBuilder,TrayIconEvent},
    Manager,State,WebviewUrl,WebviewWindow,WebviewWindowBuilder,WindowEvent,
};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

struct Shell {
    proof:String,
    status:Mutex<Option<status::Listener>>,
}

fn guard(win:&WebviewWindow, shell:&Shell, proof:&str)->Result<(),&'static str>{
    let url=win.url().map_err(|_|"origin")?;
    if win.label()!="main" || shell.proof!=proof || url.scheme()!="https" ||
        url.host_str()!=Some("tauri.localhost") || url.path()!="/shell.html" {
        return Err("untrusted");
    }
    Ok(())
}

fn focus(win:&WebviewWindow)->tauri::Result<()>{
    win.set_ignore_cursor_events(false)?;
    win.unminimize()?;
    win.show()?;
    win.set_focus()
}

#[tauri::command]
fn window_action(window:WebviewWindow,state:State<'_,Shell>,proof:String,action:String,
    value:Option<bool>,scale:Option<i32>,pet:Option<bool>)->Result<(),&'static str>{
    guard(&window,&state,&proof)?;
    match action.as_str() {
        "drag"=>window.start_dragging(),
        "top"=>window.set_always_on_top(value.ok_or("value")?),
        "through" if pet==Some(true)=>window.set_ignore_cursor_events(value.ok_or("value")?),
        "layout"=>layout::arrange(&window,scale.ok_or("scale")?,pet.ok_or("pet")?,value.unwrap_or(false)),
        "minimize"=>window.minimize(),
        "tray"=>window.hide(),
        "show"=>focus(&window),
        "quit"=>{window.app_handle().exit(0);Ok(())},
        _=>return Err("unknown"),
    }.map_err(|_|"window")
}

#[tauri::command]
fn native_notice(window:WebviewWindow,state:State<'_,Shell>,proof:String,kind:String)->Result<(),&'static str>{
    guard(&window,&state,&proof)?;
    let body=match kind.as_str() {
        "permission"=>"Codex 有权限请求",
        "stop"=>"Codex 有一轮回复已停下",
        "inbox"=>"有新消息",
        _=>return Err("unknown"),
    };
    window.app_handle().notification().builder().title("SullyOS").body(body).show().map_err(|_|"notification")
}

fn restore(app:&tauri::AppHandle,action:&str){
    if let Some(window)=app.get_webview_window("main"){
        if focus(&window).is_err(){return;}
        let script=match action{
            "home"=>"window.dispatchEvent(new Event('sully:restore'))",
            "quiet"=>"window.dispatchEvent(new Event('sully:quiet'))",
            "center"=>"window.dispatchEvent(new Event('sully:center'))",
            _=>"window.dispatchEvent(new Event('sully:wake'))",
        };
        let _=window.eval(script);
    }
}

fn main(){
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app,_,_|restore(app,"home")))
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![window_action,native_notice,status::status_events,status::hook_preview])
        .setup(|app|{
            let proof=Uuid::new_v4().simple().to_string();
            let bootstrap=r#"
                if(self===top && location.origin==="https://tauri.localhost" && location.pathname==="/shell.html"){
                    const proof="__SESSION__";
                    Object.defineProperty(window,"sullyControl",{value:(name,args={})=>window.__TAURI__.core.invoke(name,{...args,proof})});
                }
            "#.replace("__SESSION__",&proof);
            app.manage(Shell{proof,status:Mutex::new(None)});
            let win=WebviewWindowBuilder::new(app,"main",WebviewUrl::App("shell.html".into()))
                .title("SullyOS").inner_size(418.,846.).visible(false)
                .decorations(false).transparent(true).shadow(false).resizable(false).maximizable(false)
                .disable_drag_drop_handler().use_https_scheme(true)
                .initialization_script(&bootstrap)
                .on_navigation(|url|url.scheme()=="https"&&url.host_str()==Some("tauri.localhost"))
                .on_new_window(|_,_|tauri::webview::NewWindowResponse::Deny)
                .build()?;
            layout::arrange(&win,100,false,true)?;
            let show=MenuItem::with_id(app,"show","显示并恢复鼠标",true,None::<&str>)?;
            let home=MenuItem::with_id(app,"home","回到手机",true,None::<&str>)?;
            let center=MenuItem::with_id(app,"center","移回主屏幕",true,None::<&str>)?;
            let quiet=MenuItem::with_id(app,"quiet","切换安静模式",true,None::<&str>)?;
            let quit=MenuItem::with_id(app,"quit","退出 SullyOS",true,None::<&str>)?;
            let menu=Menu::with_items(app,&[&show,&home,&center,&quiet,&quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().expect("missing application icon").clone())
                .tooltip("SullyOS").menu(&menu).show_menu_on_left_click(false)
                .on_menu_event(|app,event|match event.id.as_ref(){
                    "quit"=>app.exit(0),
                    other=>restore(app,other),
                })
                .on_tray_icon_event(|tray,event|{
                    if let TrayIconEvent::Click{button:MouseButton::Left,button_state:MouseButtonState::Up,..}=event{
                        restore(tray.app_handle(),"show");
                    }
                }).build(app)?;
            let handle=win.clone();
            win.on_window_event(move |event|{
                if let WindowEvent::CloseRequested{api,..}=event {
                    if handle.hide().is_ok(){api.prevent_close();}
                }
            });
            win.show()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("SullyOS failed to open");
}
