import { COMPOSER_PACKAGE } from '@vitthas/semantics'
import type { GuideStep } from './step'

/** Composer refuses to download without HTTPS, also from its own machine. */
const allowHttp = `composer config secure-http false # because this address has no HTTPS
`

/** Laravel finds the package by itself, so there is nothing to add to the code. */
export const laravelGuide = (endpoint: string): GuideStep[] => [
  {
    title: 'Install the SDK',
    note: 'For Laravel 12 and later. Your code stays as it is. If you cache your settings or run queue workers, run php artisan config:cache and php artisan queue:restart afterwards.',
    snippets: [
      {
        title: 'Terminal',
        code: `composer config repositories.vitthas composer ${endpoint}/sdk/composer
${endpoint.startsWith('http:') ? allowHttp : ''}composer require ${COMPOSER_PACKAGE}`,
      },
    ],
  },
  {
    title: 'Measure your services',
    note: 'Middleware, controllers, queries, jobs and calls to other services are measured already. For the methods of your own classes, install the PHP extension, or name the work yourself.',
    snippets: {
      Extension: [{ title: 'On the server', code: 'pecl install opentelemetry' }],
      Code: [
        {
          title: 'app/Services/OrderService.php',
          code: `use Vitthas\\Laravel\\Vitthas;

$total = Vitthas::trace('add up the order', fn () => $this->add($order));`,
        },
      ],
    },
  },
]
