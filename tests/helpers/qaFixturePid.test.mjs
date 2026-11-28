import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFixturePid} from './qaFixturePid.mjs';
const ready=Buffer.from('{"kind":"grandchild_ready","pid":123}\n');
test('split UTF-8 byte chunks form one exact PID record and journal raw bytes',async()=>{
 const stream=new PassThrough(),observations=[];
 const result=readFixturePid(stream,{kind:'grandchild_ready',expectedPid:123,onObservation:r=>observations.push(r)});
 for(const byte of ready)stream.write(Buffer.from([byte]));
 assert.deepEqual(await result,{kind:'grandchild_ready',pid:123});
 assert.equal(observations[0].raw_base64,ready.toString('base64'));stream.end();
});
for(const [name,input,code] of [
 ['malformed','{bad}\n','PID_FRAME_MALFORMED'],['wrong kind','{"kind":"foreign","pid":123}\n','PID_FRAME_SHAPE'],
 ['extra field','{"kind":"grandchild_ready","pid":123,"x":1}\n','PID_FRAME_SHAPE'],
 ['null PID','{"kind":"grandchild_ready","pid":null}\n','PID_FRAME_IDENTITY'],
 ['wrong native PID','{"kind":"grandchild_ready","pid":124}\n','PID_FRAME_IDENTITY'],
 ['joined records',Buffer.concat([ready,ready]),'PID_FRAME_EXTRA'],['oversize','x'.repeat(1025),'PID_FRAME_OVERSIZE'],
 ['invalid UTF8',Buffer.from([255,10]),'PID_FRAME_MALFORMED']]){
 test(name,async()=>{const stream=new PassThrough(),rows=[];const result=readFixturePid(stream,{kind:'grandchild_ready',expectedPid:123,onObservation:r=>rows.push(r)});stream.end(input);await assert.rejects(result,{code});assert.equal(rows.at(-1).code,code);assert.ok(Buffer.from(rows.at(-1).raw_base64,'base64').length<=1024);});
}
test('incomplete close and timeout are fixture errors',async()=>{
 for(const close of [true,false]){const stream=new PassThrough();const result=readFixturePid(stream,{kind:'grandchild_ready',expectedPid:123,timeoutMs:10});if(close)stream.end('{');await assert.rejects(result,{code:close?'PID_FRAME_INCOMPLETE':'PID_FRAME_TIMEOUT'});stream.destroy();}
});
test('extra record after valid first record remains a latched error',async()=>{const stream=new PassThrough(),errors=[];const result=readFixturePid(stream,{kind:'grandchild_ready',expectedPid:123,onFailure:e=>errors.push(e.code)});stream.write(ready);await result;stream.end(ready);assert.deepEqual(errors,['PID_FRAME_EXTRA']);});
test('duplicate family PIDs are rejected',async()=>{const stream=new PassThrough();const result=readFixturePid(stream,{kind:'family_ready',expectedPid:123});stream.end('{"kind":"family_ready","child":123,"grandchild":123}\n');await assert.rejects(result,{code:'PID_FRAME_IDENTITY'});});
test('real native producer remains exact JSON under FORCE_COLOR and NO_COLOR',async()=>{
 const child=spawn(process.execPath,['-e',"process.stdout.write(JSON.stringify({kind:'grandchild_ready',pid:process.pid})+'\\n')"],{env:{...process.env,FORCE_COLOR:'1',NO_COLOR:'1'},stdio:['ignore','pipe','pipe']});
 const closed=once(child,'close'),stderr=[];child.stderr.on('data',b=>stderr.push(b));
 try{const record=await readFixturePid(child.stdout,{kind:'grandchild_ready',expectedPid:child.pid});assert.equal(record.pid,child.pid);assert.equal((await closed)[0],0);}finally{if(child.exitCode===null){child.kill('SIGKILL');await closed;}}
});
