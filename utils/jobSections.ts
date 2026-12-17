// A working page sizes one request. Unread sections always stay in the input queue.
export const jobPageSize=16000;
export function textSections(text:string,size=jobPageSize) {
    const parts:{start:number;end:number;text:string}[]=[];
    let start=0;
    while(start<text.length) {
        let end=Math.min(start+size,text.length);
        if(end<text.length){
            const paragraph=text.lastIndexOf('\n',end-1);
            if(paragraph>=start+size/2)end=paragraph+1;
            if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
            if(end===start)end++;
        }
        parts.push({start,end,text:text.slice(start,end)});
        start=end;
    }
    return parts;
}

export function jobMaterialSections(text:string) {
    const sections=textSections(text);
    return sections.map((part,i)=>'【求职资料'+(sections.length>1?' '+(i+1)+'/'+sections.length:'')+'】\n'+part.text);
}

export function groupBySize<T>(rows:T[],cost:(entry:T)=>number,capacity:number){
    const batches:T[][]=[];
    let used=0;
    for(const row of rows){
        const size=cost(row);
        if(!batches.length||used+size>capacity){
            batches.push([]);
            used=0;
        }
        batches[batches.length-1].push(row);
        used+=size;
    }
    return batches;
}
