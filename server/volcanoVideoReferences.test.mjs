import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVolcanoVideoInput, volcanoVideoPayloadFor } from './volcanoVideo.mjs';
const image = (i) => ({stagedUploadId: `upload_${i}`, mimeType:'image/png', size:3, fileName:`${i}.png`});
const base = { model:'doubao-seedance-2.0', prompt:'show product', ratio:'9:16', duration:5, resolution:'720p', generateAudio:true };
test('reference images retain ordering and reference role', () => {
  const input = {...base, referenceImages:[image(1), image(2)]};
  assert.deepEqual(validateVolcanoVideoInput(input), []);
  const result = volcanoVideoPayloadFor(input, '', '', ['data:image/png;base64,YWJj','data:image/png;base64,ZGVm']);
  assert.deepEqual(result.content.slice(1).map(x=>[x.role,x.image_url.url]), [['reference_image','data:image/png;base64,YWJj'],['reference_image','data:image/png;base64,ZGVm']]);
});
test('reject over five images and mixed image modes', () => {
  assert.ok(validateVolcanoVideoInput({...base,referenceImages:Array.from({length:6},(_,i)=>image(i))}).length);
  assert.ok(validateVolcanoVideoInput({...base,firstFrameImage:image(0),referenceImages:[image(1)]}).length);
});
test('reject missing data and oversized total', () => {
  assert.throws(()=>volcanoVideoPayloadFor({...base,referenceImages:[image(1)]}));
  assert.ok(validateVolcanoVideoInput({...base,referenceImages:[{...image(1),size:25*1024*1024},{...image(2),size:20*1024*1024}]}).length);
});
