const rate = 24000

export async function prepareAudio(file: File) {
  if (file.size > 32 * 1024 * 1024) throw Error('请选择 32 MB 以内的音频文件')
  const decoder = new OfflineAudioContext(1, 1, rate)
  const audio = await decoder.decodeAudioData(await file.arrayBuffer())
  if (!audio.length || audio.length > rate * 40) throw Error('请选择时长不超过 40 秒的参考音频')
  const mixer = new OfflineAudioContext(1, audio.length, rate)
  const source = mixer.createBufferSource()
  source.buffer = audio
  source.connect(mixer.destination)
  source.start()
  const samples = (await mixer.startRendering()).getChannelData(0)
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(i * 2, Math.round(v * (v < 0 ? 32768 : 32767)), true)
  }
  const chunks = []
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  return btoa(chunks.join(''))
}
