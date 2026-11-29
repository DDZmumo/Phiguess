import {createConnection} from 'node:net';
import {z} from 'zod';

// The production systemd unit owns this local socket and only runs the upstream sync command.
export function syncViaWorker(){
  const schema=z.object({changed:z.number().int().nonnegative(),updated:z.number().int().nonnegative(),commit:z.string().regex(/^[0-9a-f]{40}$/)});
  return new Promise<z.infer<typeof schema>>((resolve,reject)=>{
    const socket=createConnection('/run/phiguess-alias-sync.sock');let response='';
    socket.setEncoding('utf8');
    socket.setTimeout(125000,()=>socket.destroy(new Error('Alias sync worker timed out')));
    socket.on('data',chunk=>{response+=chunk;if(response.length>8192)socket.destroy(new Error('Invalid sync response'));});
    socket.on('error',reject);
    socket.on('end',()=>{try{resolve(schema.parse(JSON.parse(response)));}catch(error){reject(error);}});
  });
}
