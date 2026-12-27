<?php

namespace App\Mail;

use Illuminate\Mail\Mailable;

class Receipt extends Mailable
{
    public function build(): self
    {
        return $this->subject('Your receipt')->html('<p>Thank you</p>');
    }
}
