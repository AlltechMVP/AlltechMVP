import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import App from './App.jsx';
import './index.css';
import { AuthProvider } from '@/context/AuthContext.jsx';
import { ErrorBoundary } from '@/components/common/ErrorBoundary.jsx';
import { ToastProvider } from '@/components/ui/ToastProvider.jsx';

const ReviewRouter = location.protocol === 'file:' ? HashRouter : BrowserRouter;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ReviewRouter>
      <AuthProvider>
        <ErrorBoundary>
          <ToastProvider>
            <App />
          </ToastProvider>
        </ErrorBoundary>
      </AuthProvider>
    </ReviewRouter>
  </React.StrictMode>
);
