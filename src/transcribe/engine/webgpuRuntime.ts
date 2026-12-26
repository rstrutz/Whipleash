import type { HwDemotionReason } from '../hwCapability';
import type { OrtExternalDataBinding } from '../opfsWeightStore';

export interface WebGpuErrorScopeDeviceLike {
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<{ message?: string } | null>;
}

export interface WebGpuOrtEnvLike {
  env?: {
    webgpu?: {
      device?: Promise<WebGpuErrorScopeDeviceLike | null | undefined> | WebGpuErrorScopeDeviceLike | null;
    };
  };
}

export interface WebGpuSessionCreateOptions {
  executionProviders: string[];
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'layout' | 'all';
  preferredOutputLocation?: 'cpu' | 'gpu-buffer';
  enableGraphCapture?: boolean;
  externalData?: readonly OrtExternalDataBinding[];
}

export class WebGpuInferenceFaultError extends Error {
  readonly reason: HwDemotionReason;

  constructor(reason: HwDemotionReason, message: string) {
    super(message);
    this.name = 'WebGpuInferenceFaultError';
    this.reason = reason;
  }
}

const WEBGPU_ERROR_FILTERS: readonly ('validation' | 'out-of-memory' | 'internal')[] = [
  'validation',
  'out-of-memory',
  'internal',
];

export function classifyWebGpuFaultReason(err: unknown): HwDemotionReason {
  if (err instanceof WebGpuInferenceFaultError) return err.reason;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/out[- ]of[- ]memory|\boom\b|allocation|buffer size/i.test(msg)) {
    return 'oom';
  }
  if (/validation|shader|wgsl|pipeline|binding/i.test(msg)) {
    return 'validation';
  }
  if (/nan|non-finite|collapsed|all-zero/i.test(msg)) {
    return 'corrupt-output';
  }
  return 'driver';
}

/**
 * Builds hardened ONNX Runtime Web WebGPU session options:
 * - Standardizes on IO Binding (`preferredOutputLocation: 'gpu-buffer'`).
 * - Attaches optional OPFS `externalData` lazy-`Blob` shard bindings.
 * - Enables ORT Graph Capture ONLY when caller explicitly supplies static-shape GPU-buffer IO bindings.
 */
export function buildWebGpuSessionOptions(options?: {
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'layout' | 'all';
  preferredOutputLocation?: 'cpu' | 'gpu-buffer';
  enableGraphCapture?: boolean;
  hasExternalGpuIoBuffers?: boolean;
  externalData?: readonly OrtExternalDataBinding[];
}): WebGpuSessionCreateOptions {
  const canGraphCapture = Boolean(
    options?.enableGraphCapture && options?.hasExternalGpuIoBuffers,
  );
  return {
    executionProviders: ['webgpu'],
    graphOptimizationLevel: options?.graphOptimizationLevel ?? 'all',
    preferredOutputLocation: options?.preferredOutputLocation ?? 'gpu-buffer',
    ...(canGraphCapture ? { enableGraphCapture: true } : {}),
    ...(options?.externalData && options.externalData.length > 0
      ? { externalData: options.externalData }
      : {}),
  };
}

export function buildWasmSessionOptions(options?: {
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'layout' | 'all';
  externalData?: readonly OrtExternalDataBinding[];
}): WebGpuSessionCreateOptions {
  return {
    executionProviders: ['wasm'],
    graphOptimizationLevel: options?.graphOptimizationLevel ?? 'all',
    ...(options?.externalData && options.externalData.length > 0
      ? { externalData: options.externalData }
      : {}),
  };
}

/**
 * Creates a WebGPU `InferenceSession` with IO Binding (`preferredOutputLocation: 'gpu-buffer'`)
 * and guarded ORT Graph Capture: attempts `enableGraphCapture: true` ONLY when static GPU IO
 * bindings are supplied, and cleanly retries with standard WebGPU IO Binding (without Graph
 * Capture) if the runtime/adapter rejects Graph Capture on dynamic shapes or driver quirks.
 */
export async function createGuardedWebGpuSession<TSession>(options: {
  create: (sessionOptions: WebGpuSessionCreateOptions) => Promise<TSession>;
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'layout' | 'all';
  preferredOutputLocation?: 'cpu' | 'gpu-buffer';
  enableGraphCapture?: boolean;
  hasExternalGpuIoBuffers?: boolean;
  externalData?: readonly OrtExternalDataBinding[];
}): Promise<{ session: TSession; graphCaptureEnabled: boolean }> {
  const wantsCapture = Boolean(
    options.enableGraphCapture && options.hasExternalGpuIoBuffers,
  );
  if (wantsCapture) {
    try {
      const session = await options.create(
        buildWebGpuSessionOptions({
          graphOptimizationLevel: options.graphOptimizationLevel,
          preferredOutputLocation: options.preferredOutputLocation ?? 'gpu-buffer',
          enableGraphCapture: true,
          hasExternalGpuIoBuffers: true,
          externalData: options.externalData,
        }),
      );
      return { session, graphCaptureEnabled: true };
    } catch {
      // Driver or dynamic-shape Graph Capture rejection -> fall back cleanly to IO Binding only
    }
  }

  const session = await options.create(
    buildWebGpuSessionOptions({
      graphOptimizationLevel: options.graphOptimizationLevel,
      preferredOutputLocation: options.preferredOutputLocation ?? 'gpu-buffer',
      enableGraphCapture: false,
      externalData: options.externalData,
    }),
  );
  return { session, graphCaptureEnabled: false };
}

async function resolveOrtWebGpuDevice(
  ort: WebGpuOrtEnvLike,
): Promise<WebGpuErrorScopeDeviceLike | null> {
  const raw = ort.env?.webgpu?.device;
  if (!raw) return null;
  try {
    const resolved = await raw;
    if (
      resolved &&
      typeof resolved.pushErrorScope === 'function' &&
      typeof resolved.popErrorScope === 'function'
    ) {
      return resolved;
    }
  } catch {
    // Ignore device probe errors
  }
  return null;
}

/**
 * Wraps a WebGPU `session.run()` in `validation`, `out-of-memory`, and `internal` error scopes
 * (popped in reverse inside `finally`) so silent WebGPU faults ALWAYS throw `WebGpuInferenceFaultError`
 * and trigger the Auto-Demotion Circuit Breaker.
 */
export async function runWithWebGpuErrorScopes<T>(
  ort: WebGpuOrtEnvLike,
  fn: () => Promise<T>,
): Promise<T> {
  const device = await resolveOrtWebGpuDevice(ort);
  if (!device) {
    return fn();
  }

  for (const filter of WEBGPU_ERROR_FILTERS) {
    device.pushErrorScope(filter);
  }

  let fault: { reason: HwDemotionReason; message: string } | null = null;
  let value: T;
  try {
    value = await fn();
  } finally {
    for (let i = WEBGPU_ERROR_FILTERS.length - 1; i >= 0; i -= 1) {
      const filter = WEBGPU_ERROR_FILTERS[i];
      const err = await device.popErrorScope().catch(() => null);
      if (err && !fault) {
        const reason: HwDemotionReason =
          filter === 'out-of-memory'
            ? 'oom'
            : filter === 'validation'
              ? 'validation'
              : 'driver';
        fault = {
          reason,
          message: `WebGPU ${filter} error: ${err.message || 'unknown GPU failure'}`,
        };
      }
    }
  }

  if (fault) {
    throw new WebGpuInferenceFaultError(fault.reason, fault.message);
  }
  return value;
}

/**
 * Samples a Float32Array output tensor to catch NaN, Infinity, or collapsed all-zero output
 * (when `requireNonZero` is true) produced by driver/shader faults on WebGPU.
 */
export function assertValidWebGpuFloatOutput(
  data: Float32Array,
  label: string,
  options?: { requireNonZero?: boolean; maxSamples?: number },
): void {
  if (data.length === 0) return;
  const maxSamples = Math.max(64, options?.maxSamples ?? 4096);
  const step = Math.max(1, Math.floor(data.length / maxSamples));
  let maxAbs = 0;

  for (let i = 0; i < data.length; i += step) {
    const v = data[i];
    if (!Number.isFinite(v)) {
      throw new WebGpuInferenceFaultError(
        'corrupt-output',
        `${label}: non-finite WebGPU output detected at index ${i}`,
      );
    }
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
  }

  // Always check the tail element as well
  const last = data[data.length - 1];
  if (!Number.isFinite(last)) {
    throw new WebGpuInferenceFaultError(
      'corrupt-output',
      `${label}: non-finite WebGPU output detected at tail`,
    );
  }
  if (Math.abs(last) > maxAbs) maxAbs = Math.abs(last);

  if (options?.requireNonZero && maxAbs < 1e-7) {
    throw new WebGpuInferenceFaultError(
      'corrupt-output',
      `${label}: WebGPU output collapsed to all zeros`,
    );
  }
}
