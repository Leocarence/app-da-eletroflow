import React, { useEffect, useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const PwaInstallBanner: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('eletroflow_pwa_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;
    if (isStandalone) return;

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    const isIos =
      /iPhone|iPad|iPod/i.test(navigator.userAgent) &&
      !(window as any).MSStream;
    if (isIos) {
      setShowIosGuide(true);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem('eletroflow_pwa_banner_dismissed', '1');
    } catch {}
  };

  if (dismissed || (!deferredPrompt && !showIosGuide)) return null;

  return (
    <div className="px-3.5 py-2 bg-slate-950/90 border-b border-emerald-500/25 flex items-center justify-between gap-2.5 text-xs shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <Smartphone className="h-4 w-4 text-emerald-400 shrink-0" />
        {deferredPrompt ? (
          <p className="text-slate-300 truncate">
            Instale o <strong className="text-white">Eletroflow</strong> no celular para melhor estabilidade do Skywalker ao Vivo com a tela bloqueada.
          </p>
        ) : (
          <p className="text-slate-300 truncate">
            No iPhone, toque em <strong className="text-white">Compartilhar → Adicionar à Tela de Início</strong> para melhor desempenho em segundo plano.
          </p>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {deferredPrompt && (
          <button
            type="button"
            onClick={handleInstall}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Download className="h-3 w-3" />
            Instalar App
          </button>
        )}
        <button
          type="button"
          onClick={handleDismiss}
          title="Fechar aviso"
          className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
