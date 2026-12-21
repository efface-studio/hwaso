import type { OtaAsset } from '@shop/shared';

/** 한 번의 expo export에서 같은 경로는 같은 파일이다. 두 플랫폼은 업로드 결과만 공유한다. */
export function createAssetUploader(
  send: (file: string, contentType: string, ext: string) => Promise<OtaAsset>,
) {
  const uploads = new Map<string, Promise<OtaAsset>>();
  return (file: string, contentType: string, ext: string) => {
    const key = JSON.stringify([file, contentType, ext]);
    const existing = uploads.get(key);
    if (existing) return existing;
    const upload = send(file, contentType, ext).catch((error: unknown) => {
      uploads.delete(key);
      throw error;
    });
    uploads.set(key, upload);
    return upload;
  };
}
