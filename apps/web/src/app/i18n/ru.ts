/** Russian UI dictionary: the only source of user-facing strings. */
export const ru = {
  'app.title': 'Trip Pack',
  'app.tagline':
    'Загрузи всю поездку — получи готовый контент. Всё обрабатывается в браузере, файлы никуда не уходят.',
  'env.isolation.enabled': 'Изоляция страницы включена: многопоточная обработка доступна.',
  'env.isolation.disabled':
    'Изоляция страницы выключена (нет заголовков COOP/COEP): многопоточная обработка недоступна.',
} as const satisfies Record<string, string>;

export type MessageKey = keyof typeof ru;

/** Returns the Russian string for `key`. */
export function t(key: MessageKey): string {
  return ru[key];
}
