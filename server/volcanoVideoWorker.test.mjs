import test from 'node:test';
import assert from 'node:assert/strict';
import { runVolcanoVideoTask } from './volcanoVideoWorker.mjs';

test('completes a WaveSpeed prediction and stores its output URL', async () => {
  let state = {
    id:'local-task',
    status:'queued',
    input:{model:'doubao-seedance-2.5',prompt:'A short product video',duration:5,resolution:'720p',ratio:'9:16',generateAudio:true},
  };
  const result = await runVolcanoVideoTask({
    task:state,
    client:{
      createTask:async()=>({id:'pred_abc',status:'created'}),
      getTask:async()=>({id:'pred_abc',status:'completed',outputs:['https://media.wavespeed.example/video.mp4']}),
    },
    getTask:async()=>state,
    patchTask:async(_id,changes)=>{state={...state,...changes};return state;},
    storeResult:async(_id,url)=>`https://workbench.example/results/${encodeURIComponent(url)}`,
    pollIntervalMs:0,
    maxRuntimeMs:100,
    wait:async()=>{},
  });

  assert.equal(result.status,'done');
  assert.equal(result.providerTaskId,'pred_abc');
  assert.equal(state.results[0].url,'https://workbench.example/results/https%3A%2F%2Fmedia.wavespeed.example%2Fvideo.mp4');
});
