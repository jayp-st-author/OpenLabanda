/** Small square pictures of people, bands and published songs. */
import { useEffect, useState } from 'react';
import { type Band, bandPicture } from '../../online/bands.ts';
import { Button } from '../controls.tsx';
import { coverFrom } from '../cover.ts';
import { chooseFiles } from '../files.ts';
import { Face, Failed, useJob } from './bits.tsx';

/** As long as one may be as text, so that everybody's fit into the free database. The doorman says no to longer ones. */
const LARGEST = 60_000;
export async function smallPicture(file: Blob): Promise<string> {
  for (const size of [320, 240, 160, 96]) {
    const picture = await coverFrom(file, size);
    if (picture.length <= LARGEST) return picture;
  }
  throw new Error('This picture can\'t be made small enough. Choose another one.');
}

/** Whoever shows it says the name too. */
export function Picture({ src, name, size = 72 }: { src: string | null; name: string; size?: number }) {
  return src ? <img className="online-picture" src={src} alt="" width={size} height={size} /> : <Face person={{ id: '', name }} size={size} />;
}

export function BandFace({ band, size = 32 }: { band: Band; size?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    bandPicture(band).then((x) => { if (on) setSrc(x); }, console.debug);
    return () => { on = false; };
  }, [band.id, band.pictured]);
  return <Picture src={src} name={band.name} size={size} />;
}

export function PictureField({ value, name, onChange }: { value: string | null; name: string; onChange(picture: string | null): void }) {
  const { busy, error, run } = useJob();
  const choose = () => void run(async () => {
    const [file] = await chooseFiles('image/*', false);
    if (file) onChange(await smallPicture(file));
  });
  return (
    <>
      <div className="online-head">
        <Picture src={value} name={name} />
        <Button disabled={busy} onClick={choose}>{value ? 'Change picture' : 'Add a picture'}</Button>
        {value && <Button onClick={() => onChange(null)}>Remove picture</Button>}
      </div>
      <Failed>{error}</Failed>
    </>
  );
}
