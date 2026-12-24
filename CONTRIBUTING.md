# Contributing

Thanks for helping. Every kind of contribution counts, and you don't need to be a programmer.

## Without writing code

- **Test an import.** Bring in a BandLab project and tell us what sounded different. The import report has a "copy" button; paste it into the issue. It lists track types and settings, never your audio.
- **Give sounds.** Samples, drum kits and presets must be your own work, or already public domain (CC0). Please don't submit anything taken from BandLab or a commercial sample pack.
- **Report a bug.** Say what you did, what you expected and what happened.

## With code

```sh
npm install
npm run dev      # start the studio
npm test         # run the tests
npm run check    # types
```

- Keep changes small and focused on one thing.
- If you touch sound, include a test that measures the sound. If the mixer, an effect or an instrument sounds different after your change, raise `MIXER` in `src/engine/rest.ts`, so that imported songs keep their sound.
- Add a line to `CHANGELOG.md` under **Unreleased**.
- Write commit messages like `feat(import): read drum patterns` or `fix(engine): click at loop point`.

## Working on BandLab compatibility

Describe behaviour you can observe: exported files, project data from your own account, and measurements of rendered audio. **Don't** copy BandLab's code, sounds, presets or artwork, and don't use other people's private projects.

## Licence

By contributing you agree that your work is shared under [AGPL-3.0-or-later](LICENSE).
