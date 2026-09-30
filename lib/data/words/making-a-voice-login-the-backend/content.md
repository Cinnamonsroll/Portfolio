In the [first part](/words/making-a-voice-login-the-idea) we got a blob across the wire. Now the backend has to turn it into a 16 kHz mono sample of pure speech before anything clever can happen. None of this is glamorous, and all of the real difficulty is here.

## Assume every upload is garbage

The input is bytes from a browser. It could be webm, mp4, m4a, an onion, a JSON error page that a load balancer spat out, or a text file renamed to `.mp3`. So the pipeline starts by being extremely cheap about rejecting things, before it spends a second of model time.

The first three gates run on nothing but the raw bytes:

```python
# api/app/services/audio.py
def _precheck(self, payload: bytes) -> None:
    self._reject_oversized(payload)
    if not payload:
        raise EmptyAudioError("The recording was empty")
    if not self._looks_like_audio(payload):
        raise UnsupportedAudioError(
            "The uploaded file is not a recognised audio container"
        )
```

`_reject_oversized` enforces the 10 MB cap. `_looks_like_audio` is a magic-byte sniff: WAV's `RIFF`, Ogg's `OggS`, FLAC's `fLaC`, MP4's `ftyp`, EBML for matroska, MP3 sync bytes. Two bytes at the start of a file are enough to tell you it is HTML (`<`) or JSON (`{`), and those get rejected immediately. This check used to live in the frontend, until I remembered that nothing in the frontend can be trusted.

## Probing before decoding

ffprobe gets asked the cheap questions first: what container is this, what codec, how long is it. Two subprocess invocations before we decode anything.

```python
# api/app/services/audio.py
def properties(self, payload: bytes) -> AudioProperties:
    self._precheck(payload)

    command = [
        self._resolve(self._ffprobe),
        "-v", "error",
        "-print_format", "json",
        "-show_format", "-show_streams",
        "-i", "pipe:0",
    ]
    completed = self._execute(command, payload, "audio inspection")
```

The properties get checked against two allowlists: supported containers (`webm`, `matroska`, `mp4`, `mov`, `ogg`, `wav`, `mp3`, ...) and supported audio codecs (`opus`, `vorbis`, `aac`, `mp3`, `flac`, `pcm_s*`, ...). If any header says the file has no audio track, or the codec is one we do not handle, it is rejected with a 422. That one is the client's fault, not ours.

Probing first is what makes the duration gate cheap. If someone recorded a 40-minute video and helpfully attached audio to it, ffprobe tells us before ffmpeg spends time decoding it.

## The cut: 16 kHz mono, nothing else

The decode command is where the browser blob becomes the thing the model wants.

```python
# api/app/services/audio.py
command = [
    self._resolve(self._ffmpeg),
    "-hide_banner", "-nostdin", "-loglevel", "error",
    "-i", "pipe:0",
    "-vn", "-sn", "-dn",
    "-ac", str(TARGET_CHANNELS),
    "-ar", str(TARGET_SAMPLE_RATE),
    "-c:a", "pcm_s16le",
    "-f", "s16le",
    "pipe:1",
]
```

Four things happen at once. Video streams get dropped, audio is downmixed to one channel, any source sample rate is resampled to 16 kHz, and the output is raw signed 16-bit PCM. No intermediate file, no temp directory: ffmpeg reads `pipe:0` and writes `pipe:1`. Nothing touches the filesystem, which also means nothing is left on disk after a failed attempt.

Everything downstream can then assume `int16`, 1-D, 16000 Hz. That invariant is enforced at construction time:

```python
# api/app/services/audio.py
def __post_init__(self) -> None:
    if self.samples.dtype != SAMPLE_DTYPE:
        raise ValueError("NormalizedAudio expects int16 samples")
    if self.samples.ndim != 1:
        raise ValueError("NormalizedAudio expects mono (one dimensional) samples")
```

Why 16 kHz? It is an accident of the model. ECAPA-TDNN from SpeechBrain is trained on 16 kHz audio, and I picked a pretrained model instead of training one. The frontend cannot be trusted to deliver that rate, and you cannot reliably ask browsers for it anyway, so the pipeline owns it. Every container, codec and sample rate in the world funnels into one canonical format at a single chokepoint, which saves a lot of per-browser special-casing.

The silence check is dumb but correct:

```python
# api/app/services/audio.py
@property
def is_silent(self) -> bool:
    if self.samples.size == 0:
        return True
    return not bool(np.any(self.samples))
```

If every sample is literally zero it is silence. A muted microphone produces a stream of zeros. We check this after decode even though VAD would catch it anyway, because it is free and it handles the "I forgot to unmute" case.

## Actually finding the voice: Silero VAD

The audio is 16 kHz mono int16 now, but it is still a whole recording, probably with room tone before you started talking and a tail after you stopped. The voice activity detector carves out the speech.

The VAD is Silero v5, loaded as ONNX:

```python
# api/app/services/vad.py
self._model = load_silero_vad(onnx=True, sampling_rate=SAMPLE_RATE)
```

I went with Silero instead of the usual `webrtcvad` for two reasons. It is a neural network that scores every 32 ms frame with a probability of speech rather than comparing against an energy threshold, and it is much better in noisy rooms. It also runs through ONNX, so it is the one model in the stack that does not want the torch backend loaded at all.

The segmenter runs with Silero's standard knobs: 200 ms minimum speech and silence, plus a 50 ms pad on either side of a speech run so the first consonant does not get clipped.

`get_speech_timestamps` has one wrinkle: it is stateful. The model keeps recurrent state between calls, so calls have to be serialized or you get garbage. The detector holds a threading lock around every VAD call:

```python
# api/app/services/vad.py
with self._lock:
    timestamps = get_speech_timestamps(
        tensor, model,
        sampling_rate=SAMPLE_RATE,
        threshold=SPEECH_PROBABILITY_THRESHOLD,
        min_speech_duration_ms=MIN_SPEECH_DURATION_MS,
        min_silence_duration_ms=MIN_SILENCE_DURATION_MS,
        speech_pad_ms=SPEECH_PAD_MS,
        return_seconds=False,
    )
```

## Trimming, the "hull" version

The instinct is to take every segment the VAD returned and concatenate them. It is the wrong instinct. Cutting between two syllables that sit 250 ms apart turns one word into two clipped stumps. ECAPA-TDNN is spectral and trained on whole utterances, and it copes with a little silence inside its input far better than with a hard cut through a phoneme.

So trimming keeps everything from the start of the *first* segment to the end of the *last* one:

```python
# api/app/services/vad.py
def trim_to_speech(samples: np.ndarray, result: VadResult) -> np.ndarray:
    if not result.segments:
        return np.empty(0, dtype=samples.dtype)
    start = max(0, result.segments[0].start_sample)
    end = min(samples.size, result.segments[-1].end_sample)
    if end <= start:
        return np.empty(0, dtype=samples.dtype)
    return samples[start:end]
```

The head and tail silence goes, pauses in the middle stay. It is a deliberate trade: a sliver of noise between the words is worth it so that no word gets chopped.

## Minimum viable voice

A speaker embedding is only meaningful if there is enough speech to embed. Whisper for 0.2 seconds and the vector you get out is mostly room tone and microphone noise. So there are two floors:

- 0.8 seconds of total speech across the whole clip
- a longest single segment of at least 0.7 seconds

The error messages carry the real numbers, because someone who hears "that sentence was not long enough" gets annoyed in a way that is not useful to debug, while someone who reads "only 0.5s of speech was detected, which is below the 0.8s minimum" can just try again:

```python
# api/app/services/vad.py
def require_sufficient_speech(result: VadResult, settings: Settings) -> None:
    if not result.has_speech:
        raise InsufficientSpeechError("No speech was detected in the recording")
    if result.speech_seconds < settings.min_total_speech_seconds:
        raise InsufficientSpeechError(
            f"Only {result.speech_seconds:.1f}s of speech was detected, "
            f"which is below the {settings.min_total_speech_seconds:.1f}s minimum"
        )
    if result.longest_segment_seconds < settings.min_speech_seconds:
        raise InsufficientSpeechError(
            f"The longest stretch of speech was {result.longest_segment_seconds:.1f}s, "
            f"which is below the {settings.min_speech_seconds:.1f}s minimum"
        )
```

## The full order

Everything hangs together in `AudioPipeline.process_audio`, which is deliberately a straight line:

1. reject empty or oversized
2. ffprobe, reject too long
3. ffmpeg decode to 16 kHz mono int16
4. reject silent
5. VAD
6. enforce minimum speech
7. trim to the outer hull
8. hand back a `ProcessedAudio` with the trimmed samples

Every failure in there maps to a 422 with a readable message, because every one of them is the client's fault. When the *infrastructure* fails instead, a model that will not load or a database that will not connect, the error becomes a 503. Keeping those two apart is what lets the API say "your recording was silent" instead of "internal server error" every time the GPU box hiccups.

What comes out the other end is a short stretch of voice with the mic hum mostly gone, which is exactly what the embedding model wants. That is the whole flow working end to end:

{image:1}

[Part three](/words/making-a-voice-login-the-backend-part-2) turns that stretch of speech into a number that decides whether you get in.
