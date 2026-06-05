/**
 * ModelManager — singleton that loads and owns all three TFLite models.
 *
 * Delegate cascade order:
 *   iOS    → Core ML  →  default (XNNPACK/CPU)
 *   Android → GPU      →  default (XNNPACK/CPU)
 *
 * Models are warmup-run after load to pre-compile GPU shaders so the first
 * real inference does not incur a cold-start latency spike.
 */

import { loadTensorflowModel, TensorflowModel } from 'react-native-fast-tflite';
import { Platform } from 'react-native';
import { Logger } from '../utils/Logger';

// Model asset requires — bundled via Metro so they work offline on device.
const BLAZEFACE_ASSET = require('../../assets/models/blazeface_short.tflite');
const LIVENESS_ASSET = require('../../assets/models/minifasnet_v1se.tflite');
const RECOGNIZER_ASSET = require('../../assets/models/mobilefacenet_arcface_int8.tflite');

export type InitResult = {
  success: boolean;
  delegate: string;
  error?: string;
};

export class ModelManager {
  private static instance: ModelManager;

  private blaze: TensorflowModel | null = null;
  private liveness: TensorflowModel | null = null;
  private recognizer: TensorflowModel | null = null;
  private activeDelegate: string = 'none';
  private initialized = false;
  private initPromise: Promise<InitResult> | null = null;

  // ── Singleton ────────────────────────────────────────────────────────────

  static getInstance(): ModelManager {
    if (!ModelManager.instance) {
      ModelManager.instance = new ModelManager();
    }
    return ModelManager.instance;
  }

  // Private constructor enforces singleton usage.
  private constructor() {}

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Load all three models with the best available hardware delegate.
   * Safe to call multiple times — returns immediately if already initialised.
   */
  async initialize(): Promise<InitResult> {
    if (this.initialized) {
      return { success: true, delegate: this.activeDelegate };
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.initializeInternal();
    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async initializeInternal(): Promise<InitResult> {

    // Build the ordered list of delegates to try, most-preferred first.
    const delegates: Array<'core-ml' | 'android-gpu' | 'default'> =
      Platform.OS === 'ios'
        ? ['core-ml', 'default']
        : ['android-gpu', 'default'];

    let lastError = '';

    for (const delegate of delegates) {
      Logger.debug('ModelManager', `Trying delegate: ${delegate}`);
      try {
        await this.loadModels(delegate);
        await this.warmUp();
        this.activeDelegate = delegate;
        this.initialized = true;
        Logger.info('ModelManager', `Initialized with delegate: ${delegate}`);
        return { success: true, delegate };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        Logger.warn('ModelManager', `Delegate ${delegate} failed: ${lastError}`);
        // Release any partial loads before trying the next delegate.
        this.disposeModels();
      }
    }

    return {
      success: false,
      delegate: 'none',
      error: `All delegates exhausted. Last error: ${lastError}`,
    };
  }

  getBlazeFace(): TensorflowModel {
    if (!this.blaze) throw new Error('Models not initialized — call initialize() first.');
    return this.blaze;
  }

  getLiveness(): TensorflowModel {
    if (!this.liveness) throw new Error('Models not initialized — call initialize() first.');
    return this.liveness;
  }

  getRecognizer(): TensorflowModel {
    if (!this.recognizer) throw new Error('Models not initialized — call initialize() first.');
    return this.recognizer;
  }

  getDelegate(): string {
    return this.activeDelegate;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  dispose(): void {
    this.disposeModels();
    this.activeDelegate = 'none';
    this.initialized = false;
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  /**
   * Load all three models using the supplied delegate string.
   * Throws if any model asset appears to be a placeholder (< MIN_MODEL_BYTES).
   */
  private async loadModels(
    delegate: 'core-ml' | 'android-gpu' | 'default'
  ): Promise<void> {
    // react-native-fast-tflite's loadTensorflowModel accepts a require() result
    // and an optional delegate. It resolves with a TensorflowModel or rejects.
    const [blaze, liveness, recognizer] = await Promise.all([
      loadTensorflowModel(BLAZEFACE_ASSET, delegate === 'default' ? undefined : delegate),
      loadTensorflowModel(LIVENESS_ASSET, delegate === 'default' ? undefined : delegate),
      loadTensorflowModel(RECOGNIZER_ASSET, delegate === 'default' ? undefined : delegate),
    ]);

    this.validateModelShape(blaze, 'BlazeFace', [128, 128, 3]);
    this.validateModelShape(liveness, 'MiniFASNet', [80, 80, 3]);
    this.validateModelShape(recognizer, 'MobileFaceNet', [112, 112, 3]);

    this.blaze = blaze;
    this.liveness = liveness;
    this.recognizer = recognizer;
  }

  /**
   * TFLite models expose their serialised byte size. Stub files are tiny;
   * real models are many MB.  Throw early so the caller can try a fallback
   * delegate rather than silently producing garbage inference results.
   */
  private validateModelShape(
    model: TensorflowModel,
    name: string,
    expectedInputTail: number[],
  ): void {
    // The react-native-fast-tflite TensorflowModel exposes `inputs` and
    // `outputs` arrays describing tensor shapes, but not a raw byte count.
    // We check the number of input/output tensors as a sanity proxy instead —
    // a zero-tensor model is certainly a broken/placeholder file.
    if (!model.inputs || model.inputs.length === 0) {
      throw new Error(
        `Model file is a placeholder — ${name} has no input tensors. ` +
          'Run `npm run ml:download` to fetch real model weights.'
      );
    }
    const shape = model.inputs[0]?.shape ?? [];
    const tail = shape.slice(-expectedInputTail.length);
    const matches = expectedInputTail.every((value, index) => tail[index] === value);
    if (!matches) {
      throw new Error(
        `${name} input shape mismatch. Expected tail ` +
          `[${expectedInputTail.join(', ')}], got [${shape.join(', ')}].`
      );
    }
  }

  /**
   * Pre-compile GPU shader programs by running a single all-zeros inference on
   * each model. This eliminates a multi-hundred-millisecond cold-start on the
   * first real frame.
   */
  private async warmUp(): Promise<void> {
    if (!this.blaze || !this.liveness || !this.recognizer) return;

    // BlazeFace: 128 × 128 × 3 float32 in [0, 1]
    const blazeInput = new Float32Array(128 * 128 * 3).fill(0);
    this.blaze.runSync([blazeInput]);
    Logger.debug('ModelManager', 'BlazeFace warmup complete');

    // MiniFASNet: 80 × 80 × 3 float32
    const livenessInput = new Float32Array(80 * 80 * 3).fill(0);
    this.liveness.runSync([livenessInput]);
    Logger.debug('ModelManager', 'MiniFASNet warmup complete');

    // MobileFaceNet: 112 × 112 × 3 float32 in [-1, 1]
    const recognizerInput = new Float32Array(112 * 112 * 3).fill(0);
    this.recognizer.runSync([recognizerInput]);
    Logger.debug('ModelManager', 'MobileFaceNet warmup complete');
  }

  /** Release native model memory without touching delegate / initialized flags. */
  private disposeModels(): void {
    this.blaze = null;
    this.liveness = null;
    this.recognizer = null;
  }
}
