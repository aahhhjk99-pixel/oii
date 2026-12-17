import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { AuthProvider } from './contexts/AuthContext';
import './styles.css';
import { getLang, setLang, startEnglishTranslator } from './lib/i18n';

if (getLang() === 'en') setLang('en');
if (getLang() === 'en') window.addEventListener('load', () => void startEnglishTranslator());

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </React.StrictMode>,
);
