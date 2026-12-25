/** The picture of a song: any image made small and square, so it can live in the song itself. */
const SIZE = 320;

/** Cuts the middle out of a picture and makes it small. Rejects when the browser can't read the file as a picture. */
export async function coverFrom(file: Blob, size = SIZE): Promise<string> {
  const image = await createImageBitmap(file).catch(() => { throw new Error('This file can\'t be read as a picture. Choose a JPEG, PNG or WebP file.'); });
  const side = Math.min(image.width, image.height);
  const canvas = new OffscreenCanvas(size, size);
  canvas.getContext('2d')!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  image.close();
  const small = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(small);
  });
}
