import React, { createContext, useContext } from 'react';

export interface AppContextType {
  [key: string]: any; // Allows extending for all the properties exported in App.tsx
}

export const AppContext = createContext<AppContextType | undefined>(undefined);

export const useAppContext = () => {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return context;
};

