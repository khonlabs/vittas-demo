<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Symfony\Component\Console\Attribute\AsCommand;

/** Does something as soon as it is made, which is not a good idea but happens. */
#[AsCommand(name: 'rates:import')]
class ImportRates extends Command
{
    protected $signature = 'rates:import';

    public function __construct()
    {
        parent::__construct();
        file_put_contents(storage_path('made'), "yes\n", FILE_APPEND);
    }

    public function handle(): void {}
}
