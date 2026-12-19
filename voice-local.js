let recognizerPromise;

async function loadRecognizer(onProgress) {
  if (!recognizerPromise) {
    recognizerPromise = import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/+esm')
      .then(({ pipeline, env }) => {
        env.allowLocalModels = false;
        env.useBrowserCache = true;
        return pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', {
          dtype: 'q8',
          device: 'wasm',
          progress_callback: onProgress,
        });
      })
      .catch(error => { recognizerPromise = null; throw error; });
  }
  return recognizerPromise;
}

export async function transcribeKorean(blob, onProgress = () => {}) {
  if (!(blob instanceof Blob) || !blob.size) throw new Error('녹음된 소리가 없어요. 다시 눌러 말해 주세요.');
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const OfflineAudioContextClass = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AudioContextClass || !OfflineAudioContextClass) throw new Error('이 브라우저는 기기 내 음성 분석을 지원하지 않아요. Chrome을 사용해 주세요.');

  const audioContext = new AudioContextClass();
  let recognizer;
  try {
    const decoded = await audioContext.decodeAudioData(await blob.arrayBuffer());
    const frameCount = Math.ceil(decoded.duration * 16000);
    const offline = new OfflineAudioContextClass(1, frameCount, 16000);
    const mono = offline.createBuffer(1, decoded.length, decoded.sampleRate);
    const monoSamples = mono.getChannelData(0);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const samples = decoded.getChannelData(channel);
      for (let index = 0; index < samples.length; index++) monoSamples[index] += samples[index] / decoded.numberOfChannels;
    }
    const source = offline.createBufferSource();
    source.buffer = mono;
    source.connect(offline.destination);
    source.start();
    const resampled = await offline.startRendering();

    onProgress({ status: 'loading', progress: 0 });
    recognizer = await loadRecognizer(onProgress);
    const result = await recognizer({ raw: resampled.getChannelData(0), sampling_rate: 16000 }, {
      language: 'korean',
      task: 'transcribe',
    });
    const text = String(result?.text || '').trim();
    if (!text) throw new Error('음성을 알아듣지 못했어요. 빵 이름과 수량을 또렷하게 말해 주세요.');
    return text;
  } finally {
    await audioContext.close().catch(() => {});
  }
}
