import test from 'node:test';
import assert from 'node:assert/strict';
import { CME_VIDEO_MODELS, validateVolcanoVideoInput, volcanoVideoPayloadFor } from './volcanoVideo.mjs';
const image = (i) => ({stagedUploadId: `upload_${i}`, mimeType:'image/png', size:3, fileName:`${i}.png`});
const base = { model:'doubao-seedance-2.0', prompt:'show product', ratio:'9:16', duration:5, resolution:'720p', generateAudio:true };
test('MoMA video submissions use generation IDs, independent of catalog prefixes and Ark versions', () => {
  const input = { ...base, ratio: '16:9', duration: 15, referenceImages: [image(1), image(2), image(3)] };
  const urls = ['YWJj', 'ZGVm', 'Z2hp'].map(data => 'data:image/png;base64,' + data);
  const payload = volcanoVideoPayloadFor(input, 'attempt-1', '', urls, [], CME_VIDEO_MODELS);
  assert.equal(payload.model, 'doubao-seedance-2.0');
  assert.equal(payload.content.filter(item => item.role === 'reference_image').length, 3);
  assert.equal(payload.safety_identifier, 'attempt-1');
  assert.equal(volcanoVideoPayloadFor({ ...base, model: 'doubao-seedance-2.5' }, '', '', [], [], CME_VIDEO_MODELS).model, 'doubao-seedance-2.5');
  assert.equal(volcanoVideoPayloadFor(base).model, 'doubao-seedance-2-0-260128');
});
test('reference images retain ordering and reference role', () => {
  const input = {...base, referenceImages:[image(1), image(2)]};
  assert.deepEqual(validateVolcanoVideoInput(input), []);
  const result = volcanoVideoPayloadFor(input, '', '', ['data:image/png;base64,YWJj','data:image/png;base64,ZGVm']);
  assert.deepEqual(result.content.slice(1).map(x=>[x.role,x.image_url.url]), [['reference_image','data:image/png;base64,YWJj'],['reference_image','data:image/png;base64,ZGVm']]);
});
test('enforces model-specific image limits and mixed image modes', () => {
  assert.deepEqual(validateVolcanoVideoInput({...base,referenceImages:Array.from({length:9},(_,i)=>image(i))}), []);
  assert.ok(validateVolcanoVideoInput({...base,referenceImages:Array.from({length:10},(_,i)=>image(i))}).length);
  assert.deepEqual(validateVolcanoVideoInput({...base,model:'doubao-seedance-2.5',referenceImages:Array.from({length:30},(_,i)=>image(i))}), []);
  assert.ok(validateVolcanoVideoInput({...base,model:'doubao-seedance-2.5',referenceImages:Array.from({length:31},(_,i)=>image(i))}).length);
  assert.deepEqual(validateVolcanoVideoInput({...base,model:'doubao-seedance-2.5-flash',referenceImages:Array.from({length:10},(_,i)=>image(i))}), []);
  assert.ok(validateVolcanoVideoInput({...base,model:'doubao-seedance-2.5-flash',referenceImages:Array.from({length:11},(_,i)=>image(i))}).length);
  assert.ok(validateVolcanoVideoInput({...base,firstFrameImage:image(0),referenceImages:[image(1)]}).length);
});
test('reject missing data and oversized total', () => {
  assert.throws(()=>volcanoVideoPayloadFor({...base,referenceImages:[image(1)]}));
  assert.ok(validateVolcanoVideoInput({...base,referenceImages:[{...image(1),size:25*1024*1024},{...image(2),size:20*1024*1024}]}).length);
});

test('rejects reference videos outside model duration and aggregate limits', () => {
  const video = { type: 'video', assetId: 'a'.repeat(32) };
  const twoFive = { ...base, model: 'doubao-seedance-2.5', references: [video] };
  const twoZero = { ...base, references: [video] };
  assert.deepEqual(validateVolcanoVideoInput(twoFive, [30]), []);
  assert.ok(validateVolcanoVideoInput(twoFive, [30.1]).some((error) => error.includes('单个参考视频')));
  assert.ok(validateVolcanoVideoInput({ ...twoFive, references: [video, video] }, [20, 10.1]).some((error) => error.includes('参考视频总时长')));
  assert.deepEqual(validateVolcanoVideoInput(twoZero, [15]), []);
  assert.ok(validateVolcanoVideoInput(twoZero, [15.1]).some((error) => error.includes('单个参考视频')));
  assert.ok(validateVolcanoVideoInput({ ...twoZero, references: [video, video] }, [8, 7.1]).some((error) => error.includes('参考视频总时长')));
  const externalVideo = { type: 'video', url: 'https://assets.example/video.mp4' };
  assert.ok(validateVolcanoVideoInput({ ...twoZero, references: [video, video, externalVideo] }, [8, 8, null]).some((error) => error.includes('参考视频总时长')));
});
