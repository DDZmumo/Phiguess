function cdnBase(meta: string): string {
  const value = typeof document === 'undefined'
    ? ''
    : document.querySelector<HTMLMetaElement>(`meta[name="${meta}"]`)?.content ?? '';
  return value.startsWith('https://') ? value.replace(/\/+$/, '') : '';
}

const cdn = cdnBase('phiguess-public-asset-base');
const avatarCdn = cdnBase('phiguess-public-avatar-base') || cdn;
const staticPath = /^\/(?:assets|audio|characters|effects|fonts|library|reference|tutorial)\//;
const publicImage = /^\/api\/(?:showcase\/[0-9a-f-]{36}\/image|tutorial-art\/(?:ds|mirage|chaos|8000)\/(?:hd|in|at))$/i;
const avatar = /^\/api\/users\/[0-9a-f-]{36}\/avatar$/i;

export function publicAsset(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  if (avatar.test(pathname)) return avatarCdn + path;
  const allowed = staticPath.test(pathname) || publicImage.test(pathname)
    || pathname === '/favicon.png' || pathname === '/mark.svg';
  return allowed ? cdn + path : path;
}
