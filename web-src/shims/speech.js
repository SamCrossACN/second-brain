// Speech, video and document extraction need programs a browser cannot run. The server code still imports these names.
const unavailable = 'transcription is not available in the browser version';
exports.AUDIO_EXT = ['m4a', 'mp3', 'wav', 'aac', 'flac', 'caf', 'aif', 'aiff', 'mp4a'];
exports.ENGINES = { apple: { name: 'Apple Speech' }, parakeet: { name: 'Parakeet' }, whisper: { name: 'Whisper' } };
exports.status = () => [];
exports.prepare = async () => ({ ok: false, reason: unavailable });
exports.transcribe = async () => ({ ok: false, reason: unavailable });
