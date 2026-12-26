/** If the interface breaks, the song doesn't go with it. */
import { Component } from 'react';
import type { ReactNode } from 'react';
import { Button } from './controls.tsx';
import { saveBundle, saveNow } from './song.ts';
import { messageOf } from './toast.ts';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; note: string }> {
  override state = { error: null as Error | null, note: '' };
  static getDerivedStateFromError(error: Error): { error: Error } { return { error }; }
  override componentDidCatch(): void { void saveNow(); }
  override render(): ReactNode {
    const { error, note } = this.state;
    if (!error) return this.props.children;
    const copy = () => { saveBundle().then(() => this.setState({ note: 'Saved to your downloads.' }), (e) => this.setState({ note: messageOf(e) })); };
    return (
      <main className="crash">
        <h2>The studio stopped working</h2>
        <p>Your song is still here. Save a copy of it to be safe, then reload to carry on where you were.</p>
        <div>
          <Button primary large onClick={copy}>Save a copy of your song</Button>
          <Button large onClick={() => location.reload()}>Reload</Button>
        </div>
        {note && <p role="status">{note}</p>}
        <p className="dim">What went wrong: {messageOf(error)}</p>
      </main>
    );
  }
}
