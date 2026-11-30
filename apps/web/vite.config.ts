import { defineConfig, type HtmlTagDescriptor, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

function adminMaintenance():Plugin{
  return {name:'phiguess-admin-maintenance',configureServer(server){
    const folder=process.env.PHIGUESS_ADMIN_STATE_DIR;
    if(!folder)return;
    server.middlewares.use(async(req,res,next)=>{
      const path=req.url?.split('?')[0];
      if(path!=='/'&&path!=='/index.html'&&path!=='/maintenance/notice.json')return next();
      try{
        const notice=await readFile(resolve(folder,'admin-offline.json'));
        res.setHeader('Cache-Control','no-store');
        if(path==='/maintenance/notice.json'){res.setHeader('Content-Type','application/json');res.end(notice);return;}
        res.statusCode=503;res.setHeader('Content-Type','text/html; charset=utf-8');
        res.end(await readFile(resolve(server.config.publicDir,'maintenance/index.html')));
      }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')next();else next(error as Error);}
    });
  }};
}

function maintenanceFiling(): Plugin {
  let filing = '';
  return {
    name: 'phiguess-maintenance-filing',
    apply: 'build',
    configResolved(config) {
      const value = config.env.VITE_ICP_NUMBER;
      filing = typeof value === 'string' ? value.trim() : '';
    },
    generateBundle() {
      if (filing) this.emitFile({
        type: 'asset',
        fileName: 'maintenance/filing.json',
        source: JSON.stringify({ number: filing }),
      });
    },
  };
}

function cdnMetadata(): Plugin {
  const configured=process.env.PHIGUESS_PUBLIC_ASSET_BASE?.trim();
  const publicAssetBase=configured ? `${configured.replace(/\/+$/,'')}/` : undefined;
  let publicBase='/';
  const bases=[
    ['phiguess-public-avatar-base',process.env.PHIGUESS_AVATAR_CDN_BASE?.trim()],
    ['phiguess-static-media-base',process.env.PHIGUESS_STATIC_MEDIA_BASE?.trim()],
  ];
  return {
    name: 'phiguess-cdn-metadata',
    config() {
      if (!publicAssetBase) return;
      return {
        experimental: {
          renderBuiltUrl(filename, {type}) {
            if (type === 'public' && !/^(?:fonts|library\/fonts)\//.test(filename)) {
              return `${publicAssetBase}${filename}`;
            }
          },
        },
      };
    },
    configResolved(config) {
      publicBase=publicAssetBase ?? config.base;
    },
    transformIndexHtml():HtmlTagDescriptor[] {
      return [
        {tag:'meta',attrs:{name:'phiguess-public-asset-base',content:publicBase},injectTo:'head'},
        ...bases.flatMap<HtmlTagDescriptor>(([name,base])=>base?[{
          tag: 'meta',
          attrs: {name,content:base},
          injectTo: 'head',
        }]:[]),
      ];
    },
  };
}

export default defineConfig({
  cacheDir:resolve('node_modules/.vite-phiguess',process.env.PHIGUESS_PREVIEW_PORT||'5174'),
  plugins: [react(), maintenanceFiling(), cdnMetadata(),adminMaintenance()],
  server: {
    host: '127.0.0.1', port: Number(process.env.PHIGUESS_PREVIEW_PORT || 5174), strictPort: true,
    fs:{deny:['.env','.env.*','*.{crt,pem,key,p12,pfx,cer,der}','.npmrc','.yarnrc.yml','**/.git/**',
      '**/storage/preview/**','**/storage/admin-preview/**']},
    proxy: {
      '^/admin(?:/|$)':{target:process.env.PHIGUESS_ADMIN_TARGET||'http://127.0.0.1:3020',changeOrigin:false},
      '/api': { target: process.env.API_TARGET || 'http://127.0.0.1:3000', changeOrigin: true },
      '/socket.io': { target: process.env.API_TARGET || 'http://127.0.0.1:3000', ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
