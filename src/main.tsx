import '@fontsource/barlow-semi-condensed/latin-400.css';
import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-ext-400.css';
import '@fontsource/barlow-semi-condensed/latin-ext-500.css';
import '@fontsource/barlow-semi-condensed/latin-ext-600.css';
import '@fontsource-variable/jost/wght.css';
import './ui/theme.css';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';
import { ErrorBoundary } from './ui/ErrorBoundary.tsx';

const root = document.getElementById('root')!;
// index.html has already said that this browser can't run the studio.
if (!root.firstChild) createRoot(root).render(<ErrorBoundary><App /></ErrorBoundary>);
