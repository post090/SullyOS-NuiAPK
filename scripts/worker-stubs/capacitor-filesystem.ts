// Deployment source detection reaches native update helpers through a dynamic
// import. Workers never enter that branch and have no local APK filesystem.
export const Directory = { Cache: 'CACHE' };
const unavailable = (): never => { throw new Error('Capacitor Filesystem is unavailable in workers'); };
export const Filesystem = {
  mkdir: unavailable,
  deleteFile: unavailable,
  downloadFile: unavailable,
  addListener: unavailable,
  getUri: unavailable,
};
