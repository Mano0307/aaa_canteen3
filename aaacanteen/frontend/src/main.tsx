import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider, CartProvider, CollegeProvider, ToastProvider } from './state';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter><ToastProvider><AuthProvider><CollegeProvider><CartProvider><App /></CartProvider></CollegeProvider></AuthProvider></ToastProvider></BrowserRouter></StrictMode>,
);
