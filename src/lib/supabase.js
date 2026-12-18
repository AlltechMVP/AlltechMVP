// Staging-only replacement. Never initialize a remote client in a review build.
export { supabase } from '../staging/reviewStore.js';
