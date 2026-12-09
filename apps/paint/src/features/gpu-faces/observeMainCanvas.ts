/** Observes published main-thread WebGPU frames after the canvas's current texture has expired. */
export function observeMainCanvas(canvas: HTMLCanvasElement, receive: (frame: HTMLVideoElement) => void): () => void {
  const video = document.createElement('video');
  if (!canvas.captureStream || !video.requestVideoFrameCallback) {
    return () => {};
  }

  video.muted = true;
  video.playsInline = true;
  const stream = canvas.captureStream(15);
  video.srcObject = stream;
  let callback: number | undefined;
  let stopped = false;

  document.addEventListener('visibilitychange', syncPlayback);
  syncPlayback();

  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', syncPlayback);
    if (callback !== undefined) {
      video.cancelVideoFrameCallback(callback);
    }

    stream.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  };

  function syncPlayback() {
    if (document.hidden) {
      video.pause();
      return;
    }

    callback ??= video.requestVideoFrameCallback(presented);
    void video.play().catch((error: unknown) => {
      if (!stopped && !document.hidden) {
        console.warn('Could not observe the displayed paint canvas.', error);
      }
    });
  }

  function presented() {
    receive(video);
    callback = video.requestVideoFrameCallback(presented);
  }
}
