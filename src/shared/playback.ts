// 只读播放线索。网站声明的媒体会话没有 DOM 来源编号。
export interface Playback {
  state?: MediaSessionPlaybackState;
  title?: string;
  artist?: string;
  audible?: true;
  detached?: { kind: 'audio' | 'video'; time: number; duration: number | null; protected?: true }[];
  partial?: true;
}

export function playbackActive(playback?: Playback) {
  return !!(playback?.state === 'playing' || playback?.audible || playback?.detached?.length);
}

export const mediaReady = 'yezhou:media-ready';
export const mediaPlay = 'yezhou:media-play';
export const mediaStop = 'yezhou:media-stop';
