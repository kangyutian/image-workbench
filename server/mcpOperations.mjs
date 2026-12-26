import { createHash, randomUUID } from "node:crypto";

const POLL_AFTER_SECONDS = 5;
const inFlight = new WeakMap();

function resultForTask(task, publicTask = (value) => value) {
  return {
    task_id: task.id,
    kind: task.kind,
    status: task.status,
    poll_after_seconds: POLL_AFTER_SECONDS,
    task: publicTask(task),
  };
}

function resultForSuite(suite, publicSuite = (value) => value, task = null) {
  return {
    suite_id: suite.id,
    status: suite.status,
    poll_after_seconds: POLL_AFTER_SECONDS,
    suite: publicSuite(suite),
    ...(task ? { task_id: task.id } : {}),
  };
}

function fingerprintOf({ idempotency_key, ...parameters }) {
  const json = JSON.stringify(parameters, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash("sha256").update(json).digest("hex");
}

function conflict(message) {
  return Object.assign(new Error(message), { statusCode: 409 });
}

function checkParameters(previous, fingerprint) {
  if (!previous.fingerprint) throw conflict("旧请求没有参数摘要，请核对原任务，勿重复提交。");
  if (previous.fingerprint !== fingerprint) throw conflict("该请求标识已用于不同的参数。");
}

async function recoverPending(deps, toolName, input, reservedId) {
  // The task can already be committed even if the response was never saved.
  // Only use owner-scoped reads. The scheduler owns recovery of queued tasks.
  if (toolName !== "create_upload_ticket" && toolName !== "cancel_task" && deps.getTask) {
    const taskId = toolName === "create_product_suite" ? `suite-${reservedId}` : reservedId;
    try {
      const task = await deps.getTask({ taskId, owner: deps.owner });
      if (task?.id === taskId) {
        if (toolName !== "create_product_suite" && toolName !== "retry_product_suite_slot") return resultForTask(task);
        const suiteId = toolName === "create_product_suite" ? reservedId : input.suite_id;
        if (task.suiteId === suiteId && deps.getProductSuite) {
          const suite = await deps.getProductSuite({ suiteId, owner: deps.owner });
          if (suite?.id === suiteId) return resultForSuite(suite, undefined, task);
        }
      }
    } catch (error) {
      if (error.statusCode !== 404) throw error;
    }
  }
  throw conflict("该请求正在处理或结果尚未确认，请核对原任务，勿重复提交。");
}

async function rememberOrCreate(deps, toolName, input, create, prepare) {
  const { owner, idempotency: store } = deps;
  if (!store?.get || !store.put) throw new Error("MCP 幂等存储不可用。");
  if (!input.idempotency_key?.trim()) throw Object.assign(new Error("请求标识不能为空。"), { statusCode: 400 });
  const scopedKey = `${toolName}:${input.idempotency_key}`.trimEnd();
  const key = JSON.stringify([String(owner.accountId || owner.username).trim(), scopedKey]);
  const fingerprint = fingerprintOf(input);
  // Each stateless HTTP request gets a fresh operations object but shares the store.
  if (!inFlight.has(store)) inFlight.set(store, new Map());
  const requests = inFlight.get(store);
  const active = requests.get(key);
  if (active) {
    checkParameters(active, fingerprint);
    return active.promise;
  }

  const run = async () => {
    let previous = store.get(owner, scopedKey);
    let prepared;
    const pending = { status: "pending", fingerprint, reservedId: randomUUID(), createdAt: new Date().toISOString() };
    if (!previous) {
      // Only read-only preparation may run before the durable reservation.
      if (prepare) prepared = await prepare();
      if (store.reserve) previous = store.reserve(owner, scopedKey, pending);
      else store.put(owner, scopedKey, pending);
    }
    if (previous) {
      checkParameters(previous, fingerprint);
      if (previous.response) return previous.response;
    }

    // A thrown mutation or failed completion write may follow a committed task.
    // Never release the reservation or retry the mutation on an uncertain result.
    const { response, enqueue } = previous
      ? { response: await recoverPending(deps, toolName, input, previous.reservedId) }
      : await create(pending.reservedId, prepared);
    const reservation = previous ?? pending;
    let result = response;
    if (store.complete) result = store.complete(owner, scopedKey, reservation, response);
    else store.put(owner, scopedKey, { ...reservation, status: "completed", response });
    if (enqueue) deps.enqueue(enqueue);
    return result;
  };
  const promise = Promise.resolve().then(run).finally(() => requests.delete(key));
  requests.set(key, { fingerprint, promise });
  return promise;
}

function imageModelRequest(model, options = {}) {
  const modelId = String(model || "");
  if (modelId === "image2" || modelId === "image-2") return { provider: "image2", nanoModel: "gpt-image-2", ...options };
  if (modelId === "gpt-image-2" || modelId === "gpt-image-2.5-sunburst") return { provider: "image2", nanoModel: modelId, ...options };
  if (modelId.startsWith("grok-")) return { provider: "grok", nanoModel: modelId, ...options };
  if (modelId.startsWith("kling-image-")) return { provider: "kling", nanoModel: modelId, ...options };
  return { provider: "nanobanana", nanoModel: modelId, ...options };
}

async function resolveMedia(deps, refs, mediaKind) {
  return Promise.all((refs || []).filter(Boolean).map((ref) => deps.resolveMediaRef(ref, { mediaKind, owner: deps.owner })));
}

function normalizeBodyType(bodyType) {
  return { fat: "plus", voluptuous: "curvy" }[bodyType] || bodyType;
}

export function createMcpOperations(deps) {
  const publicTask = deps.publicTask || ((value) => value);
  const publicSuite = deps.publicSuite || ((value) => value);
  const createTask = (toolName, input, prepare) => rememberOrCreate(deps, toolName, input, async (reservedId, taskInput) => {
    const task = await deps.createTask(taskInput, deps.owner, reservedId);
    return { response: resultForTask(task, publicTask), enqueue: task };
  }, prepare);

  return {
    listCapabilities: () => deps.capabilities(),
    getUpload: ({ uploadId }) => deps.getUpload({ uploadId, owner: deps.owner }),
    listTasks: (filters) => deps.listTasks({ ...filters, owner: deps.owner }),
    getTask: ({ taskId }) => deps.getTask({ taskId, owner: deps.owner }),
    listProductSuites: () => deps.listProductSuites({ owner: deps.owner }),
    getProductSuite: ({ suiteId }) => deps.getProductSuite({ suiteId, owner: deps.owner }),
    getTaskDownload: ({ taskId }) => deps.getTaskDownload({ taskId, owner: deps.owner }),
    getProductSuiteDownload: ({ suiteId }) => deps.getProductSuiteDownload({ suiteId, owner: deps.owner }),

    createUploadTicket: (input) => rememberOrCreate(deps, "create_upload_ticket", input, async () => ({
      response: await deps.createUploadTicket({ ...input, owner: deps.owner }),
    })),

    createImageTask: (input) => createTask("create_image_task", input, async () => {
      const options = input.options && typeof input.options === "object" ? input.options : {};
      return {
        kind: "image",
        ...imageModelRequest(input.model, options),
        prompt: input.prompt,
        images: await resolveMedia(deps, input.images, "image"),
        ...(input.count === undefined ? {} : { count: input.count }),
        ...(input.aspect_ratio ? { aspectRatio: input.aspect_ratio } : {}),
        ...(input.resolution ? { resolution: input.resolution } : {}),
        ...(input.quality ? { quality: input.quality } : {}),
      };
    }),

    createVideoTask: (input) => createTask("create_video_task", input, async () => {
      const frames = await resolveMedia(deps, [input.first_frame, input.end_frame], "image");
      return {
        kind: "video",
        ...(input.options && typeof input.options === "object" ? input.options : {}),
        modelId: input.model,
        prompt: input.prompt || "",
        referenceImages: frames,
        ...(input.motion_reference ? { motionVideo: await deps.resolveMediaRef(input.motion_reference, { mediaKind: "video", owner: deps.owner }) } : {}),
        ...(input.duration === undefined ? {} : { duration: input.duration }),
        ...(input.aspect_ratio ? { aspectRatio: input.aspect_ratio } : {}),
        ...(input.resolution ? { resolution: input.resolution } : {}),
        ...(input.audio === undefined ? {} : { generateAudio: input.audio }),
      };
    }),

    createCutoutTask: (input) => createTask("create_cutout_task", input, async () => {
      const image = await deps.resolveMediaRef(input.image, { mediaKind: "image", owner: deps.owner });
      return { mode: "product-cutout", provider: "bria", nanoModel: "bria-extract-object", prompt: "main product", backgroundMode: input.background, images: [image] };
    }),

    createProductSuite: (input) => rememberOrCreate(deps, "create_product_suite", input, async (reservedId, suiteInput) => {
      const { task, suite } = await deps.createProductSuite(suiteInput, deps.owner, reservedId);
      return { response: resultForSuite(suite, publicSuite, task), enqueue: task };
    }, async () => {
      const productImages = await resolveMedia(deps, input.product_images?.length ? input.product_images : [input.product_image], "image");
      const backgroundImage = input.background_image ? await deps.resolveMediaRef(input.background_image, { mediaKind: "image", owner: deps.owner }) : null;
      const modelReferenceImage = input.model_reference_image ? await deps.resolveMediaRef(input.model_reference_image, { mediaKind: "image", owner: deps.owner }) : null;
      return {
        images: productImages,
        backgroundImages: backgroundImage ? [backgroundImage] : [],
        ...(modelReferenceImage ? { modelReferenceImage } : {}),
        backgroundMode: backgroundImage ? "custom" : "white",
        productName: input.product_name || "",
        sellingPoints: input.selling_points || "",
        style: input.visual_style || "",
        model: input.model || "kling",
        gender: input.gender || "female",
        bodyType: normalizeBodyType(input.body_type || "balanced"),
        ageRange: input.age_range || "25-35",
        hairStyle: input.hair_style || "natural-loose",
        hairColor: input.hair_color || "natural",
        skinTone: input.skin_tone || "natural",
        modelAppearance: input.model_appearance || "unspecified",
        modelAppearanceCustom: input.model_appearance_custom || "",
        prompts: input.prompts || {},
      };
    }),

    retryTask: (input) => rememberOrCreate(deps, "retry_task", input, async (reservedId) => ({
      response: resultForTask(await deps.retryTask({ taskId: input.task_id, owner: deps.owner, reservedId }), publicTask),
    })),
    cancelTask: (input) => rememberOrCreate(deps, "cancel_task", input, async () => ({
      response: resultForTask(await deps.cancelTask({ taskId: input.task_id, owner: deps.owner }), publicTask),
    })),
    retryProductSuiteSlot: (input) => rememberOrCreate(deps, "retry_product_suite_slot", input, async (reservedId) => {
      const retried = await deps.retryProductSuiteSlot({ suiteId: input.suite_id, slot: input.slot, owner: deps.owner, reservedId });
      return { response: resultForSuite(retried.suite, publicSuite, retried.task) };
    }),
  };
}
