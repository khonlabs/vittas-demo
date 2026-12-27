<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Outgoing;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Mail\Events\MessageSent;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Kind;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/** Emails that the app sends, by the class that made them. Never who gets them, or what they say. */
final class MailSteps
{
    private ?Step $step = null;

    public static function watch(Application $app): void
    {
        $steps = new self;
        $events = $app->make('events');
        $events->listen(MessageSending::class, Safely::listener(static function (MessageSending $event) use ($steps): void {
            $mail = $event->data['__laravel_mailable'] ?? $event->data['__laravel_notification'] ?? null;
            $steps->step = Step::start(
                'send '.(is_string($mail) ? Code::nameOf($mail) : 'mail'),
                Layer::External,
                'Mail facade',
                kind: Kind::Client,
                isAside: true,
            );
            if ($steps->step !== null) {
                $steps->step->entry->openCall($steps->step, TransportExceptionInterface::class);
            }
        }));
        $events->listen(MessageSent::class, Safely::listener(static function () use ($steps): void {
            $steps->step?->end();
            $steps->step = null;
        }));
    }
}
