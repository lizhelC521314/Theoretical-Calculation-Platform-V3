import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import { MaterialApp } from './material/MaterialApp';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MaterialApp />
  </React.StrictMode>,
);
