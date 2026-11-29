const ezAsset=/^https:\/\/cdn\.phiguess\.cn\/assets\/(?:ez\/[a-f0-9-]{36}\.webp|ez-preload\/[a-f0-9-]{36}\.bin)$/;
const originalAsset=/^https:\/\/originals\.phiguess\.cn\/original\/[a-f0-9-]{36}\.webp\?auth_key=\d{10}-0-0-[a-f0-9]{32}$/;

export async function fetchArtwork(fetcher:typeof fetch,path:string,init:RequestInit&{headers?:Record<string,string>}){
  const response=await fetcher(path,{...init,headers:{...init.headers,Accept:'application/json'},redirect:'error'});
  const type=response.headers.get('Content-Type')?.split(';',1)[0];
  if(!response.ok||type!=='application/json')return response;
  const {url}=await response.json();
  if(typeof url!=='string'||(!ezAsset.test(url)&&!originalAsset.test(url)))throw new Error('Invalid artwork CDN URL');
  // Start a separate request so the game bearer header never participates in a CDN redirect.
  return fetcher(url,{credentials:'omit',redirect:'error',mode:'cors',signal:init.signal,cache:init.cache,priority:init.priority});
}
