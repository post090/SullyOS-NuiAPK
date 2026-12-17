use tauri::{LogicalSize, PhysicalPosition, WebviewWindow};

#[derive(Debug,PartialEq)]
pub struct Rect { pub x:i32,pub y:i32,pub width:f64,pub height:f64 }
pub fn place(area:(i32,i32,u32,u32),scale:f64,percent:i32,pet:bool,position:Option<(i32,i32)>) -> Rect {
    let (left,top,w,h)=area;
    let (width,height)=if pet{(174.0,194.0)}else{(418.0,846.0)};
    let factor=(percent.clamp(65,160) as f64 / 100.0)
        .min((h as f64-8.0)/(scale*height)).min((w as f64-8.0)/(scale*width)).max(0.1);
    let width:f64=width*factor;
    let height:f64=height*factor;
    let dx=(w as i32-(width*scale).ceil() as i32).max(0);
    let dy=(h as i32-(height*scale).ceil() as i32).max(0);
    let (x,y)=position.unwrap_or_else(||if pet{(left+dx-18,top+dy-22)}else{(left+dx/2,top+dy/2)});
    Rect{x:x.clamp(left,left+dx),y:y.clamp(top,top+dy),width,height}
}
pub fn arrange(win:&WebviewWindow,percent:i32,pet:bool,center:bool)->tauri::Result<()>{
    let monitor=if center{win.primary_monitor()?}else{win.current_monitor()?}.or(win.primary_monitor()?);
    if let Some(screen)=monitor {
        let area=screen.work_area();
        let previous=if center{None}else{win.outer_position().ok().map(|p|(p.x,p.y))};
        let frame=place((area.position.x,area.position.y,area.size.width,area.size.height),screen.scale_factor(),percent,pet,previous);
        win.set_size(LogicalSize::new(frame.width,frame.height))?;
        win.set_position(PhysicalPosition::new(frame.x,frame.y))?;
    }
    Ok(())
}
#[test]
fn recovers_windows_at_every_scale(){
    for factor in [1.,1.25,1.5,2.]{
        let frame=place((-1366,20,1366,726),factor,160,false,Some((3000,-500)));
        assert!(frame.x>=-1366&&frame.y>=20);
        assert!(frame.height*factor<726.);
        assert!((frame.width/frame.height-418./846.).abs()<1e-6);
        assert!(frame.x as f64+frame.width*factor<=0.);
    }
    let companion=place((0,0,1366,728),1.25,100,true,None);
    assert!(companion.x>1000&&companion.y>400);
}
