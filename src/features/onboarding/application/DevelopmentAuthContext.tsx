import { createContext, useContext } from 'react';
import type { DevelopmentAuth } from './developmentAuth';

export const DevelopmentAuthContext = createContext<DevelopmentAuth | null>(null);
export const useDevelopmentAuth = () => useContext(DevelopmentAuthContext);
