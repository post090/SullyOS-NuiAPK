import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type Snapshot<T> = {id:string; loading:boolean; data?:T; error?:string};

export function useCharacterRecord<T>(id:string|null, read:(id:string)=>Promise<T>) {
    const [snapshot,setSnapshot]=useState<Snapshot<T>>();
    const current=useRef<string|null>(null);
    const revision=useRef(0);
    const reload=useCallback(async()=>{
        if (!id || current.current!==id) return;
        const request=++revision.current;
        setSnapshot({id,loading:true});
        try {
            const data=await read(id);
            if (request===revision.current) setSnapshot({id,loading:false,data});
        } catch {
            if (request===revision.current) setSnapshot({id,loading:false,error:'读取失败'});
        }
    },[id,read]);
    useLayoutEffect(()=>{
        current.current=id;
        if (id) void reload();
        else setSnapshot(undefined);
        return ()=>{ ++revision.current; current.current=null; };
    },[id,reload]);
    const selected=snapshot?.id===id ? snapshot : undefined;
    return {data:selected?.data,loading:selected?.loading ?? !!id,error:selected?.error,reload};
}
