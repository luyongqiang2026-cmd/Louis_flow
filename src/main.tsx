import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './lib/theme';
import App from './App';

/**
 * LouisFlow React 前端挂载入口
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
