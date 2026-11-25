import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api.ts';
import { Alert } from './ui/alert.tsx';

export function errorKey(err: unknown): string {
  if (err instanceof ApiError) return `errors.${err.code}`;
  return 'errors.internal';
}

export function ErrorMessage({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  return <Alert tone="danger">{t(errorKey(error))}</Alert>;
}
