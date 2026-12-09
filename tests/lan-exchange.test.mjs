import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createGateway } from '../server/gateway.mjs';

const {outputFiles} = await build({entryPoints:['src/core/sync/transport.ts'],bundle:true,format:'esm',platform:'node',write:false,plugins:[{
    name:'loopback',setup(builder){
        builder.onResolve({filter:/^\.\.\/(native-runtime|platform-bridge)$/},args=>({path:args.path,namespace:'fixture'}));
        builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const isNativeRuntime=()=>true,platformFetch=fetch,detectRuntimeFlavor=()=>"native";'}));
    },
}]});
const {requestPeer}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
async function listen(context,server){
    server.listen(0,'127.0.0.1');await once(server,'listening');
    context.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
    return `http://127.0.0.1:${server.address().port}`;
}
test('slow exchange outlives the handshake deadline on the client and gateway; broken bodies return a gateway error',async context=>{
    let interrupt=false;
    const address=await listen(context,http.createServer((req,res)=>{
        req.resume();res.writeHead(200,{'Content-Type':'application/json'});
        if(req.url==='/hello'){res.end('{"protocol":2}');return;}
        res.write('{"packet":');if(interrupt)setTimeout(()=>res.destroy(),50);else setTimeout(()=>res.end('null}'),21000);
    }));
    const gateway=await listen(context,createGateway({databasePath:':memory:'}));
    const peer={address,secret:'test'},packet={iv:'fixture',ciphertext:'fixture'};
    const forward=()=>fetch(`${gateway}/api/tipsy-isle/lan-request`,{method:'POST',body:JSON.stringify({...peer,route:'exchange',packet})});
    assert.deepEqual(await requestPeer(peer,'hello'),{protocol:2});
    const results=await Promise.all([requestPeer(peer,'exchange',packet),forward().then(response=>response.json())]);
    assert.deepEqual(results,[{packet:null},{packet:null}]);
    interrupt=true;const interrupted=await forward();assert.equal(interrupted.status,502);assert.match((await interrupted.json()).error,/局域网传输连接失败/);
});
