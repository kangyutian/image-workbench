import test from 'node:test';
import assert from 'node:assert/strict';
import { createVolcanoVideoClient, validateVolcanoVideoInput, volcanoVideoPayloadFor } from './volcanoVideo.mjs';
const image = (i) => ({stagedUploadId: `upload_${i}`, mimeType:'image/png', size:3, fileName:`${i}.png`});
const base = { model:'doubao-seedance-2.0', prompt:'show product', ratio:'9:16', duration:5, resolution:'720p', generateAudio:true };
test('reference images retain ordering and reference role', () => {
  const input = {...base, referenceImages:[image(1), image(2)]};
  assert.deepEqual(validateVolcanoVideoInput(input), []);
  const result = volcanoVideoPayloadFor(input, '', '', ['data:image/png;base64,YWJj','data:image/png;base64,ZGVm']);
  assert.equal(result.model, 'bytedance/seedance-2.0');
  assert.deepEqual(result.reference_images, ['data:image/png;base64,YWJj','data:image/png;base64,ZGVm']);
});
test('reject images above the selected upstream model limit and mixed image modes', () => {
  assert.ok(validateVolcanoVideoInput({...base,referenceImages:Array.from({length:10},(_,i)=>image(i))}).length);
  assert.ok(validateVolcanoVideoInput({...base,firstFrameImage:image(0),referenceImages:[image(1)]}).length);
});
test('reject missing data and oversized total', () => {
  assert.throws(()=>volcanoVideoPayloadFor({...base,referenceImages:[image(1)]}));
  assert.ok(validateVolcanoVideoInput({...base,referenceImages:[{...image(1),size:25*1024*1024},{...image(2),size:20*1024*1024}]}).length);
});

test('requires a prompt and accepts documented 1080p resolutions for fast and flash models', () => {
  assert.ok(validateVolcanoVideoInput({...base, prompt:'', referenceImages:[image(1)]}).some(error => error.includes('提示词')));
  assert.deepEqual(validateVolcanoVideoInput({...base,model:'doubao-seedance-2.0-fast',resolution:'1080p'}), []);
  assert.deepEqual(validateVolcanoVideoInput({...base,model:'doubao-seedance-2.5-flash',resolution:'1080p'}), []);
});

test('builds the requested WaveSpeed Seedance 2.5 model route and payload', () => {
  const input = {...base, model:'doubao-seedance-2.5', duration:30, resolution:'1080p', referenceImages:[image(1),image(2)]};
  assert.deepEqual(validateVolcanoVideoInput(input), []);
  const payload = volcanoVideoPayloadFor(input, '', '', ['data:image/png;base64,YWJj','data:image/png;base64,ZGVm']);
  assert.equal(payload.model, 'bytedance/seedance-2.5');
  assert.equal(payload.aspect_ratio, '9:16');
  assert.equal(payload.duration, 30);
  assert.equal(payload.resolution, '1080p');
  assert.deepEqual(payload.reference_images, ['data:image/png;base64,YWJj','data:image/png;base64,ZGVm']);

  const flash = volcanoVideoPayloadFor({...base,model:'doubao-seedance-2.5-flash',resolution:'720p'}, '', '');
  assert.equal(flash.model, 'bytedance/seedance-2.5-flash');
});

test('uploads local reference images then submits once to the WaveSpeed reference route', async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({url:String(url),options});
    if (String(url).endsWith('/api/v3/media/uploads')) return {
      ok:true,status:200,json:async()=>({code:200,data:{download_url:'https://media.example/ref.png',upload:{url:'https://storage.example/upload',method:'PUT',headers:{'Content-Type':'image/png'}}}}),
    };
    if (String(url)==='https://storage.example/upload') return {ok:true,status:204};
    if (String(url).endsWith('/api/v3/bytedance/seedance-2.5/reference-to-video')) return {
      ok:true,status:200,json:async()=>({code:200,data:{id:'pred_123',status:'created'}}),
    };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const client=createVolcanoVideoClient({apiKey:'test-key',fetchImpl});
  const result=await client.createTask({model:'bytedance/seedance-2.5',prompt:'Use the reference',reference_images:['data:image/png;base64,YWJj'],duration:30});
  assert.equal(result.id,'pred_123');
  assert.equal(requests.length,3);
  assert.equal(requests[0].options.method,'POST');
  assert.equal(requests[0].options.headers.Authorization,'Bearer test-key');
  assert.equal(requests[1].options.method,'PUT');
  assert.equal(requests[1].options.headers.Authorization,undefined);
  assert.equal(requests[2].options.method,'POST');
  assert.equal(requests[2].options.headers.Authorization,'Bearer test-key');
  assert.deepEqual(JSON.parse(requests[2].options.body).reference_images,['https://media.example/ref.png']);
});
