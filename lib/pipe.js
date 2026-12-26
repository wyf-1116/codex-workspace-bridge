import {randomBytes} from 'node:crypto';
import {mkdir,writeFile,rename,unlink,readFile} from 'node:fs/promises';
import net from 'node:net';
import {createBridgeAuthorizer,createWorkspaceEnsurer} from './workspace.js';

import path from 'node:path';
import {runtimeDir} from './workspace.js';
export const inject=['workspaceRegistry'];

export async function startPipe(ctx,onSuccess){
  await mkdir(runtimeDir,{recursive:true,mode:0o700});
  const registry=ctx.workspaceRegistry;
  if(typeof registry?.list!=='function'||typeof registry.create!=='function')
    throw new Error('Unsupported Harness workspaceRegistry');
  const service=createWorkspaceEnsurer({registry,authorize:createBridgeAuthorizer()});
  const channel=randomBytes(32).toString('hex'), token=randomBytes(32).toString('hex');
  const file=path.join(runtimeDir,'channel.json');
  const tmp=path.join(runtimeDir,channel+'.tmp');
  const clients=new Set();
  const server=net.createServer(client=>{
    clients.add(client);
    client.once('close',()=>clients.delete(client));
    client.on('error',()=>client.destroy());
    client.setTimeout(12000,()=>client.destroy());
    let data=Buffer.alloc(0), done=false;
    const finish=value=>client.end(JSON.stringify(value)+'\n');
    client.on('data',chunk=>{
      if(done)return;
      if(data.length+chunk.length>8192)return client.destroy();
      data=Buffer.concat([data,chunk]);
      if(!data.includes(10))return;
      done=true;
      try{
        const q=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
        if(q.token!==token||typeof q.root!=='string'||Object.keys(q).length!==2) return client.destroy();
        service.ensure(q.root).then(value=>{onSuccess();finish(value);},e=>finish({error:{code:e.code||'ERROR',message:'Workspace registration refused'}}));
      }catch{client.destroy();}
    });
  });
  server.maxConnections=12;
  await new Promise((ok,fail)=>{
    server.once('error',fail);
    server.listen('\\\\.\\pipe\\dsh-workspace-'+channel,ok);
  });
  try{
    await writeFile(tmp,JSON.stringify({channel,token}),{flag:'wx',mode:0o600});
    await rename(tmp,file);
  }catch(e){server.close();throw e;}
  const cleanup=async()=>{
    for(const c of clients)c.destroy();
    server.close();
    await service.drain();
    try{if(JSON.parse(await readFile(file,'utf8')).channel===channel)await unlink(file);}catch{}
  };
  if(typeof ctx.effect==='function') ctx.effect(()=>cleanup);
  else ctx.on('dispose',cleanup);
  return server;
}
