export async function fetchDriveMedia(url, options, fetchImpl = fetch) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetchImpl(url, options);
      const transient = [429, 500, 502, 503, 504].includes(response.status) ||
        (response.ok && response.headers.get('Content-Type')?.includes('text/html'));
      if (!transient || attempt >= 1) return response;
      await response.body?.cancel();
    } catch (error) {
      if (error.name === 'AbortError' || attempt >= 1) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 350));
  }
}

export function matchesDriveRange(response, start, end, size) {
  const length = response.headers.get('Content-Length');
  if (length && Number(length) !== end - start + 1) return false;
  if (response.status === 206) return response.headers.get('Content-Range') === 'bytes ' + start + '-' + end + '/' + size;
  return response.status === 200 && start === 0 && end === size - 1 && Boolean(length);
}
