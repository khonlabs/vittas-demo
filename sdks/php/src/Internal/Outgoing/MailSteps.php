<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Outgoing;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Mail\Events\MessageSent;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Kind;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Started;
use Vittas\Laravel\Internal\Core\Step;

/** Emails that the app sends, by the class that made them. Never who gets them, or what they say. */
final class MailSteps
{
    private ?Step $step = null;

    public static function watch(Application $app): void
    {
        $steps = new self;
        $events = $app->make('events');
        $events->listen(MessageSending::class, Safely::listener($steps->begin(...)));
        // A listener of the app can stop an email, and then Laravel does not ask this one. It has to come last.
        Started::then($app, static fn () => $events->listen(MessageSending::class, Safely::listener(
            static fn () => $steps->step?->waitFor('mail', TransportExceptionInterface::class),
        )));
        $events->listen(MessageSent::class, Safely::listener(static function () use ($steps): void {
            $steps->step?->end();
            $steps->step = null;
        }));
    }

    private function begin(MessageSending $event): void
    {
        $mail = $event->data['__laravel_mailable'] ?? $event->data['__laravel_notification'] ?? null;
        $this->step = Step::start(
            'send '.(is_string($mail) ? Code::nameOf($mail) : 'mail'),
            Layer::External,
            'Mail facade',
            kind: Kind::Client,
            isAside: true,
        );
    }
}
