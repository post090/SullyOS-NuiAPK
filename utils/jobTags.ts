export const jobTag = /\[\[JOB_(?:SCOPE|VIEW|SEARCH|NOTE_READ|SET|EDIT|UPDATE|ROUND|INTERVIEW|WAITING|DEL|NOTE|NOTE_EDIT|NOTE_DEL|EDGE_ADD|EDGE_DEL|GAP_ADD|GAP_DEL|DIRECTION)(?::[^\]]*)?\]\]/g;

export function isJobTag(text: string) {
    const match = text.match(jobTag);
    return match?.length === 1 && match[0] === text && !text.slice(2).includes('[[');
}
