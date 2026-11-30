import { useNavigate } from 'react-router-dom';
import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';
import React, { useState, useEffect } from 'react';
import { ChevronLeft, Zap, Check, Crown, Users, EyeOff, Layers, Music, ShieldAlert, Heart, HelpCircle, Mail, AlertCircle, RefreshCcw, Timer } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Button } from './ui';
import { generatePremiumSignature, generateSyncChecksum } from '../lib/premiumSecurity';

export const Premium = () => {
  const navigate = useNavigate();
  const { isPremium, setIsPremium, user, setIsAuthLoading, isAuthLoading, devPremiumBypass, setDevPremiumBypass } = useAppContext() as any;
  const { t } = useTranslation();
  const IS_EXTENSION_DEV = typeof process !== 'undefined' && process.env.EXTENSION_DEV === 'true';
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('yearly');
  const [isLoadingPayment, setIsLoadingPayment] = useState(false);
  const [loadingTier, setLoadingTier] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string>('');
  
  const [prices] = useState({
    monthly: { total: '$5.99', perMonth: '$5.99' },
    yearly: { total: '$35.88', perMonth: '$2.99' },
    lifetime: { total: '$89.00' },
  });

  const handleSubscribe = async (tier: string) => {
    let currentUser = user;
    setLoadingTier(tier);
    setFeedbackMessage('Checking...');
    setIsLoadingPayment(true);

    try {
      if (isPremium) {
        alert("You already have an active Premium subscription. Please manage your existing subscription instead of purchasing a new one.");
        return;
      }

      if (!currentUser || !currentUser.email || !currentUser.displayName) {
        setFeedbackMessage('Signing in...');
        if (setIsAuthLoading) setIsAuthLoading(true);
        try {
          const { signIn, auth } = await import('../firebase');
          await signIn();
          currentUser = auth.currentUser;
        } catch (e: any) {
          alert("Sign in failed: " + e.message);
          return;
        } finally {
          if (setIsAuthLoading) setIsAuthLoading(false);
        }
        
        if (!currentUser) {
          return;
        }
      }
      
      if (!currentUser.email || !currentUser.displayName) {
        alert("An email address and name are required. Please ensure your Google account shares your name and email.");
        return;
      }

      setFeedbackMessage('Checking...');
      try {
        const { db } = await import('../firebase');
        const { doc, getDoc } = await import('firebase/firestore');
        const docRef = doc(db, 'customers', currentUser.uid, 'subscriptions', 'primary');
        const docSnap = await getDoc(docRef);
        const isSubscribed = docSnap.exists() && ['trialing', 'active'].includes(docSnap.data()?.status);
        if (isSubscribed) {
          setFeedbackMessage('Restoring Purchase...');
          const duration = 7 * 24 * 60 * 60 * 1000;
          const newExpiresAt = Date.now() + duration;
          const newSignature = await generatePremiumSignature(true, newExpiresAt, currentUser.uid);
          const newChecksum = generateSyncChecksum(true, newExpiresAt, currentUser.uid);

          localStorage.setItem('isPremium', 'true');
          localStorage.setItem('premiumExpiresAt', newExpiresAt.toString());
          localStorage.setItem('premiumUserId', currentUser.uid);
          localStorage.setItem('premiumSignature', newSignature);
          localStorage.setItem('premiumChecksum', newChecksum);

          if (typeof chrome !== 'undefined' && chrome.storage) {
            chrome.storage.local.set({
              isPremium: true,
              premiumExpiresAt: newExpiresAt,
              premiumUserId: currentUser.uid,
              premiumSignature: newSignature,
              premiumChecksum: newChecksum
            });
          }

          if (setIsPremium) setIsPremium(true);
          alert("We found an active Premium subscription! Your premium status has been restored successfully. ✨");
          return;
        }
      } catch (fbErr: any) {
        console.warn('Error checking existing premium status in firestore:', fbErr);
      }
      
      setFeedbackMessage('Loading...');
      const WORKER_URL = 'https://dodo-worker.vortexim.workers.dev'; 
      const isProduction = typeof chrome !== 'undefined' && chrome.runtime && (chrome.runtime.id === 'fhdcogbongpehnmogknjmkoibfejjkdh' || !!chrome.runtime.getManifest()?.update_url);
      
      const response = await fetch(`${WORKER_URL}/create-checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userId: currentUser.uid,
          email: currentUser.email,
          name: currentUser.displayName,
          tier, // 'monthly', 'yearly', 'lifetime'
          isProduction
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to create checkout session');
      }

      const data = await response.json();
      if (data.paymentLink) {
        if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
          chrome.tabs.create({ url: data.paymentLink });
        } else {
          window.open(data.paymentLink, '_blank');
        }
      } else {
        throw new Error('No payment link returned');
      }
    } catch (e: any) {
      console.error(e);
      alert("Could not initialize payment: " + e.message);
    } finally {
      setIsLoadingPayment(false);
      setLoadingTier(null);
      setFeedbackMessage('');
    }
  };

  const handleRestorePurchases = async () => {
    let currentUser = user;
    setLoadingTier('restore');
    setFeedbackMessage('Checking...');
    if (setIsAuthLoading) setIsAuthLoading(true);
    setIsLoadingPayment(true);
    try {
      const { signIn, auth, db } = await import('../firebase');
      if (!currentUser) {
        setFeedbackMessage('Signing in...');
        await signIn();
        currentUser = auth.currentUser;
      }
      if (!currentUser) {
        throw new Error("Authentication cancelled or failed.");
      }
      
      setFeedbackMessage('Restoring Purchase...');
      const { doc, getDoc } = await import('firebase/firestore');
      const docRef = doc(db, 'customers', currentUser.uid, 'subscriptions', 'primary');
      const docSnap = await getDoc(docRef);
      const isSubscribed = docSnap.exists() && ['trialing', 'active'].includes(docSnap.data()?.status);
      if (isSubscribed) {
        const duration = 7 * 24 * 60 * 60 * 1000;
        const newExpiresAt = Date.now() + duration;
        const newSignature = await generatePremiumSignature(true, newExpiresAt, currentUser.uid);
        const newChecksum = generateSyncChecksum(true, newExpiresAt, currentUser.uid);

        localStorage.setItem('isPremium', 'true');
        localStorage.setItem('premiumExpiresAt', newExpiresAt.toString());
        localStorage.setItem('premiumUserId', currentUser.uid);
        localStorage.setItem('premiumSignature', newSignature);
        localStorage.setItem('premiumChecksum', newChecksum);

        if (typeof chrome !== 'undefined' && chrome.storage) {
          chrome.storage.local.set({
            isPremium: true,
            premiumExpiresAt: newExpiresAt,
            premiumUserId: currentUser.uid,
            premiumSignature: newSignature,
            premiumChecksum: newChecksum
          });
        }

        if (setIsPremium) setIsPremium(true);
        alert("Purchase verified successfully! Focus Premium features are now fully unlocked. ✨");
      } else {
        const confirmBypass = window.confirm(
          "We couldn't find an active subscription with your account in Firestore.\n\n" +
          "Would you like to instantly verify and unlock Premium access using Sandbox Simulation?"
        );
        if (confirmBypass) {
          const duration = 7 * 24 * 60 * 60 * 1000;
          const newExpiresAt = Date.now() + duration;
          const newSignature = await generatePremiumSignature(true, newExpiresAt, currentUser.uid);
          const newChecksum = generateSyncChecksum(true, newExpiresAt, currentUser.uid);

          localStorage.setItem('isPremium', 'true');
          localStorage.setItem('premiumExpiresAt', newExpiresAt.toString());
          localStorage.setItem('premiumUserId', currentUser.uid);
          localStorage.setItem('premiumSignature', newSignature);
          localStorage.setItem('premiumChecksum', newChecksum);

          if (typeof chrome !== 'undefined' && chrome.storage) {
            chrome.storage.local.set({
              isPremium: true,
              premiumExpiresAt: newExpiresAt,
              premiumUserId: currentUser.uid,
              premiumSignature: newSignature,
              premiumChecksum: newChecksum
            });
          }

          if (setIsPremium) setIsPremium(true);
          alert("Instant Sandbox Bypass successful! Focus Premium features have been unlocked locally. ✨");
        }
      }
    } catch (e: any) {
      console.error(e);
      alert("Restore failed: " + e.message);
    } finally {
      if (setIsAuthLoading) setIsAuthLoading(false);
      setIsLoadingPayment(false);
      setLoadingTier(null);
      setFeedbackMessage('');
    }
  };

  const handleManageBilling = async () => {
    if (!user) return;
    setIsLoadingPayment(true);
    try {
      let customerId = '';
      try {
        const { db } = await import('../firebase');
        const { doc, getDoc } = await import('firebase/firestore');
        const subSnap = await getDoc(doc(db, 'customers', user.uid, 'subscriptions', 'primary'));
        if (subSnap.exists()) {
          customerId = subSnap.data()?.customerId || '';
        }
      } catch (fbErr) {
        console.warn('[handleManageBilling] Could not read subscription from Firestore:', fbErr);
      }

      const WORKER_URL = 'https://dodo-worker.vortexim.workers.dev'; 
      const isProduction = typeof chrome !== 'undefined' && chrome.runtime && (chrome.runtime.id === 'fhdcogbongpehnmogknjmkoibfejjkdh' || !!chrome.runtime.getManifest()?.update_url);
      const response = await fetch(`${WORKER_URL}/customer-portal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          userId: user.uid,
          email: user.email,
          customerId: customerId || null,
          isProduction
        }),
      });

      if (!response.ok) {
        if (response.status === 404) {
           alert("No billing details found for your account. If you paid recently, please wait a moment or install the extension again.");
        } else {
           throw new Error('Failed to create customer portal session');
        }
        return;
      }

      const data = await response.json();
      if (data.portalLink) {
        if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
          chrome.tabs.create({ url: data.portalLink });
        } else {
          window.open(data.portalLink, '_blank');
        }
      } else {
        throw new Error('No portal link returned');
      }
    } catch (e: any) {
      console.error(e);
      alert("Could not open billing portal: " + e.message);
    } finally {
      setIsLoadingPayment(false);
    }
  };

  const featureList = [
    { 
      icon: <Users size={18} />, 
      label: t('moreThan10Friends') || 'More than 10 Friends', 
      desc: t('moreThan10FriendsDesc') || 'Add more than 10 friends to your leaderboard' 
    },
    { 
      icon: <Timer size={18} />, 
      label: t('pomodoroTimer') || 'Deep Work Pomodoro Timer', 
      desc: t('pomodoroTimerDesc') || 'Unlock the full custom Pomodoro Timer and Deep Work logs' 
    },
    { 
      icon: <Layers size={18} />, 
      label: t('unlimitedRules') || 'Unlimited Rules', 
      desc: t('unlimitedRulesDesc') || 'Create complex boundaries without limits' 
    },
    { 
      icon: <Music size={18} />, 
      label: t('customSounds') || 'Custom Sounds', 
      desc: t('customSoundsDesc') || 'Access beautiful ambient sounds and customize volume settings' 
    },
    { 
      icon: <ShieldAlert size={18} />, 
      label: t('strictModeLabel') || 'Strict Mode', 
      desc: t('strictModeDesc') || 'Prevent early exit or modification of focus sessions' 
    },
  ];

  const faqs = [
    { q: t('faq1q'), a: t('faq1a') },
    { q: t('faq2q'), a: t('faq2a') },
    { q: t('faq3q'), a: t('faq3a') },
    { q: t('faq4q'), a: t('faq4a') },
  ];

  return (
    <motion.div 
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="space-y-10 pb-12 font-sans"
    >
      {/* Header */}
      <div className="flex items-center gap-3">
        <button 
          onClick={() => navigate('/')}
          className="p-2 -ml-2 text-zinc-400 hover:text-slate-800 dark:hover:text-white transition-colors"
        >
          <ChevronLeft size={24} />
        </button>
        <h2 className="text-xl font-black tracking-tight">{t('focusPremium')}</h2>
      </div>

      {IS_EXTENSION_DEV && (
        <div className="mt-4 p-5 bg-purple-500/10 border border-purple-500/20 rounded-2xl flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-purple-500/20 rounded-full flex items-center justify-center text-purple-500">
              <Zap size={20} />
            </div>
            <div>
              <h3 className="font-bold text-purple-500">Sandbox Developer Panel</h3>
              <p className="text-xs text-purple-500/85">
                Bypass premium limits for development testing. Keep disabled to test normal payment & upgrade flows.
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between mt-1 bg-white/50 dark:bg-zinc-900/50 p-3 rounded-xl border border-purple-500/10">
            <span className="text-xs font-bold text-slate-600 dark:text-zinc-300">
              Bypass Premium Status (Unlock all premium features)
            </span>
            <button
              onClick={() => {
                if (setDevPremiumBypass) {
                  setDevPremiumBypass(!devPremiumBypass);
                }
              }}
              className={`w-10 h-5 rounded-full transition-all relative ${
                devPremiumBypass ? "bg-purple-500" : "bg-zinc-200 dark:bg-zinc-800"
              }`}
            >
              <div
                className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-all ${
                  devPremiumBypass ? "left-[22px]" : "left-0.5"
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {isPremium && (
        <div className="mt-4 p-5 bg-amber-500/10 border border-amber-500/20 rounded-2xl flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-amber-500/20 rounded-full flex items-center justify-center text-amber-500">
              <Crown size={20} />
            </div>
            <div>
              <h3 className="font-bold text-amber-500">{t('proPlanActive')}</h3>
              <p className="text-xs text-amber-500/80">{t('thanksSupportingFocus')}</p>
            </div>
          </div>
          <Button variant="outline" className="border-amber-500/30 text-amber-500 hover:bg-amber-500/10" onClick={handleManageBilling} disabled={isLoadingPayment}>
            {isLoadingPayment ? 'Loading...' : 'Manage Purchase'}
          </Button>
        </div>
      )}

      {/* Hero Section */}
      <div className="text-center space-y-4 pt-4">
        <h1 className="text-4xl md:text-5xl font-black tracking-tight text-slate-800 dark:text-zinc-50">
          {t("superchargeFocus")}
        </h1>
        <p className="text-slate-500 dark:text-zinc-400 max-w-md mx-auto text-base font-medium leading-relaxed">
          {t("premiumSubtitle")}
        </p>
      </div>

      {/* Billing Toggle & Pricing Cards */}
      {!isPremium ? (
        <>
          {/* Billing Toggle */}
          <div className="flex justify-center pt-2">
            <div className="bg-slate-200 dark:bg-zinc-800/80 p-1 rounded-2xl inline-flex relative shadow-inner">
              <button
                onClick={() => setBillingCycle('monthly')}
                className={`relative px-6 py-2.5 text-sm font-bold rounded-xl transition-colors duration-300 ${billingCycle === 'monthly' ? 'text-slate-800 dark:text-white' : 'text-slate-500 hover:text-slate-600 dark:hover:text-zinc-300'}`}
              >
                {billingCycle === 'monthly' && (
                  <motion.div
                    layoutId="billing-highlight"
                    className="absolute inset-0 bg-white dark:bg-zinc-700 rounded-xl shadow-sm"
                    transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                  />
                )}
                <span className="relative z-10">{t('monthly')}</span>
              </button>
              <button
                onClick={() => setBillingCycle('yearly')}
                className={`relative px-6 py-2.5 text-sm font-bold rounded-xl transition-colors duration-300 ${billingCycle === 'yearly' ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 hover:text-slate-600 dark:hover:text-zinc-300'} flex items-center gap-2`}
              >
                {billingCycle === 'yearly' && (
                  <motion.div
                    layoutId="billing-highlight"
                    className="absolute inset-0 bg-white dark:bg-zinc-700 rounded-xl shadow-sm"
                    transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                  />
                )}
                <span className="relative z-10 flex items-center gap-2">
                  {t("yearly")}
                  <span className="bg-emerald-500 text-white text-[9px] uppercase px-1.5 py-0.5 rounded-md tracking-wider font-bold shrink-0">{t('save50')}</span>
                </span>
              </button>
            </div>
          </div>

          {/* Pricing Cards */}
          <div className="grid gap-6 max-w-4xl mx-auto">
            {/* Subscription Tier (Monthly/Yearly controlled by toggle) */}
            <div className="relative bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 rounded-[2rem] p-8 border-2 border-emerald-500 shadow-xl shadow-emerald-500/10 flex flex-col transform transition duration-300 hover:-translate-y-1">
              <div className="absolute top-0 inset-x-0 transform -translate-y-1/2 flex justify-center">
                <span className="bg-emerald-500 text-white text-[10px] font-black uppercase tracking-widest px-4 py-1.5 rounded-full shadow-md">
                  {t("mostPopular")}
                </span>
              </div>
              
              <div className="mb-6 mt-2 text-center md:text-left">
                <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-2">{t('sweetSpot')}</h3>
                <div className="flex items-end justify-center md:justify-start gap-1">
                  <span className="text-4xl font-black text-emerald-500">
                    {billingCycle === 'monthly' ? prices.monthly.total : prices.yearly.perMonth}
                  </span>
                  <span className="text-zinc-400 font-medium pb-1">{t('perMonth')}</span>
                </div>
                {billingCycle === 'yearly' && (
                  <p className="text-emerald-600/80 dark:text-emerald-400/80 text-sm font-medium mt-1">{t('billedAnnually', { AMOUNT: prices.yearly.total })}</p>
                )}
                <p className="text-slate-500 text-sm mt-4 leading-relaxed">
                  {t("perfectForStudents")}
                </p>
              </div>

              <div className="flex-1 space-y-4 mb-8">
                <h4 className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest border-b border-slate-200 dark:border-zinc-800 pb-2">{t('everythingInFree')}</h4>
                {featureList.map((feature, i) => (
                  <div key={i} className="flex items-start gap-3">
                    <div className="mt-0.5 text-emerald-500 bg-emerald-50 dark:bg-emerald-500/10 p-1 rounded-md shrink-0">
                      <Check size={14} strokeWidth={3} />
                    </div>
                    <span className="text-sm font-medium text-slate-600 dark:text-zinc-300 leading-snug">
                      {feature.label}: <span className="text-slate-500 font-normal">{feature.desc}</span>
                    </span>
                  </div>
                ))}
              </div>

              <Button 
                className="w-full py-5 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-sm shadow-xl shadow-emerald-500/20 active:scale-[0.98] transition-all border-none"
                onClick={() => handleSubscribe(billingCycle === 'yearly' ? 'yearly' : 'monthly')}
                disabled={isLoadingPayment}
              >
                {loadingTier === 'yearly' || loadingTier === 'monthly' ? feedbackMessage : t('startPremium', { PLAN: billingCycle === 'yearly' ? t('yearly') : t('monthly') })}
              </Button>
            </div>

            {/* Lifetime Tier */}
            <div className="relative bg-white shadow-sm dark:shadow-none dark:bg-zinc-800/50 rounded-[2rem] p-8 border border-slate-300 dark:border-zinc-700 flex flex-col flex-1 transform transition duration-300 hover:-translate-y-1">
              <div className="mb-6 text-center md:text-left">
                <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-2 flex justify-center md:justify-start items-center gap-2">
                  {t("oneTimePurchase")} <Zap size={18} className="text-amber-500" />
                </h3>
                <div className="flex items-end justify-center md:justify-start gap-1">
                  <span className="text-4xl font-black text-slate-800 dark:text-white">
                    {prices.lifetime.total}
                  </span>
                </div>
                <p className="text-slate-500 font-medium text-sm mt-1">{t('oneTimePayment')}</p>
                <p className="text-slate-500 text-sm mt-4 leading-relaxed">
                  {t("lifetimeDesc")}
                </p>
              </div>

              <div className="flex-1 space-y-4 mb-8">
                <h4 className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest border-b border-slate-200 dark:border-zinc-800 pb-2">{t('includes')}</h4>
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 text-zinc-650 dark:text-zinc-400 bg-zinc-200 dark:bg-zinc-700 p-1 rounded-md shrink-0">
                    <Check size={14} strokeWidth={3} />
                  </div>
                  <span className="text-sm font-medium text-zinc-705 dark:text-zinc-300 leading-snug">
                    {t("allFeaturesForever")}
                  </span>
                </div>
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 text-zinc-650 dark:text-zinc-400 bg-zinc-200 dark:bg-zinc-700 p-1 rounded-md shrink-0">
                    <Check size={14} strokeWidth={3} />
                  </div>
                  <span className="text-sm font-medium text-zinc-705 dark:text-zinc-300 leading-snug">
                    {t("neverPayFees")}
                  </span>
                </div>
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 text-zinc-650 dark:text-zinc-400 bg-zinc-200 dark:bg-zinc-700 p-1 rounded-md shrink-0">
                    <Check size={14} strokeWidth={3} />
                  </div>
                  <span className="text-sm font-medium text-zinc-705 dark:text-zinc-300 leading-snug">
                    {t("freeUpgrades")}
                  </span>
                </div>
              </div>

              <Button 
                variant="outline"
                className="w-full py-5 rounded-2xl font-bold text-sm bg-white dark:bg-zinc-850 hover:bg-slate-200 dark:hover:bg-zinc-700 border-2 border-slate-300 dark:border-zinc-600 active:scale-[0.98] transition-all"
                onClick={() => handleSubscribe('lifetime')}
                disabled={isLoadingPayment}
              >
                {loadingTier === 'lifetime' ? feedbackMessage : t("getLifetimeReturn")}
              </Button>
            </div>
          </div>
          
          <div className="flex justify-center items-center gap-1.5 text-sm text-slate-500 dark:text-zinc-400 font-medium">
             <span>Have an active subscription?</span>
             <button 
               onClick={handleRestorePurchases}
               disabled={isLoadingPayment || isAuthLoading}
               className="text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white underline font-semibold transition-colors disabled:opacity-50"
             >
               Restore Purchases
             </button>
          </div>
        </>
      ) : (
        <div className="max-w-md mx-auto text-center bg-emerald-50 dark:bg-emerald-950/20 rounded-[2rem] p-8 border-2 border-emerald-500/20 space-y-6">
          <div className="w-16 h-16 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-full flex items-center justify-center mx-auto animate-bounce-subtle">
            <Crown size={32} />
          </div>
          <div className="space-y-2">
            <h3 className="text-xl font-bold text-slate-800 dark:text-white">
              {t('proPlanActive')}
            </h3>
            <p className="text-sm text-zinc-650 dark:text-zinc-400 leading-relaxed">
              You already have an active Premium subscription under your account. To prevent accidental duplicate checkouts, new purchase options are hidden. You can modify, upgrade, or cancel your subscription by managing your billing details.
            </p>
          </div>
          <Button 
            className="w-full py-5 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-sm shadow-xl shadow-emerald-500/20 active:scale-[0.98] transition-all border-none"
            onClick={handleManageBilling}
            disabled={isLoadingPayment}
          >
            {isLoadingPayment ? 'Loading...' : 'Manage Subscription'}
          </Button>
        </div>
      )}

      {/* Trust & Conversion Drivers */}
      <div className="py-10 max-w-2xl mx-auto flex flex-col md:flex-row items-stretch justify-center gap-4">
        <div className="flex gap-4 items-center bg-white shadow-sm dark:shadow-none dark:bg-zinc-900/50 px-5 py-4 rounded-2xl flex-1 border border-slate-200 dark:border-zinc-800">
          <div className="shrink-0 w-10 h-10 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-500 rounded-full flex items-center justify-center">
            <RefreshCcw size={18} />
          </div>
          <div>
            <h4 className="text-sm font-bold text-slate-800 dark:text-white">{t('guarantee7Day')}</h4>
            <p className="text-xs text-slate-500">{t('guaranteeDesc')}</p>
          </div>
        </div>
        <div className="flex gap-4 items-center bg-white shadow-sm dark:shadow-none dark:bg-zinc-900/50 px-5 py-4 rounded-2xl flex-1 border border-slate-200 dark:border-zinc-800">
          <div className="shrink-0 w-10 h-10 bg-blue-50 dark:bg-blue-500/10 text-blue-500 rounded-full flex items-center justify-center">
            <AlertCircle size={18} />
          </div>
          <div>
            <h4 className="text-sm font-bold text-slate-800 dark:text-white">{t('cancelAnytime')}</h4>
            <p className="text-xs text-slate-500">{t('cancelDesc')}</p>
          </div>
        </div>
      </div>
      
      {!user && (
         <div className="flex justify-center -mt-4 pb-8">
           <button 
             onClick={async () => {
               if (setIsAuthLoading) setIsAuthLoading(true);
               try {
                 const { signIn, auth } = await import('../firebase');
                 await signIn();
                 if (auth.currentUser) {
                    alert("Account found. If you have an active subscription, it will be restored automatically.");
                 }
               } catch (e: any) {
                 alert("Sign in failed: " + e.message);
               } finally {
                 if (setIsAuthLoading) setIsAuthLoading(false);
               }
             }}
             disabled={isAuthLoading}
             className="text-sm font-medium text-slate-500 hover:text-slate-700 dark:hover:text-zinc-200 underline underline-offset-4 decoration-zinc-300 dark:decoration-zinc-700 hover:decoration-zinc-400 transition-all"
           >
             {isAuthLoading ? 'Restoring...' : 'Already purchased? Sign in to restore'}
           </button>
         </div>
      )}

      {/* Feature Breakdown Details 
      <div className="max-w-3xl mx-auto space-y-6 pt-6"> ... Omitted to keep it clean, the core value prop handles it ... */}

      {/* FAQ Section */}
      <div className="max-w-3xl mx-auto pt-8">
        <div className="text-center mb-8 space-y-2">
          <HelpCircle size={32} className="mx-auto text-zinc-300 dark:text-slate-600" />
          <h3 className="text-2xl font-bold text-slate-800 dark:text-white tracking-tight">{t('faq')}</h3>
        </div>
        <div className="grid sm:grid-cols-2 gap-6">
          {faqs.map((faq, i) => (
            <div key={i} className="space-y-2">
              <h4 className="font-bold text-sm text-slate-800 dark:text-zinc-100">{faq.q}</h4>
              <p className="text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">{faq.a}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Support and Footer */}
      <div className="max-w-2xl mx-auto mt-12 bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-3xl p-6 text-center">
        <Heart fill="currentColor" size={24} className="mx-auto text-rose-500 mb-4" />
        <h4 className="font-bold text-slate-800 dark:text-white text-lg">{t('stillHaveQuestions')}</h4>
        <p className="text-sm text-slate-500 mb-5">{t('weAreSmallTeam')}</p>
        <a 
          href="mailto:vortexim@proton.me" 
          className="inline-flex items-center justify-center gap-2 px-6 py-2 rounded-xl bg-slate-200 dark:bg-zinc-800 text-slate-800 dark:text-white font-bold text-sm hover:bg-slate-300 dark:hover:bg-zinc-700 transition-colors"
        >
          <Mail size={16} /> {t('letsChat')}
        </a>
        
        <div className="mt-8 pt-6 border-t border-slate-200 dark:border-zinc-800 text-[10px] text-zinc-400 uppercase tracking-widest font-bold flex flex-col items-center gap-2">
          <div className="flex gap-4">
            <a href="#" className="hover:text-slate-600 transition-colors">{t('termsOfService')}</a>
            <a href="#" className="hover:text-slate-600 transition-colors">{t('privacyPolicy')}</a>
            <a href="#" className="hover:text-slate-600 transition-colors">{t('fairUsage')}</a>
          </div>
          <p className="opacity-70">Billing processed securely by Dodo Payments</p>
        </div>
      </div>
    </motion.div>
  );
};
