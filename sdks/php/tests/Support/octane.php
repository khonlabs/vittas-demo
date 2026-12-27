<?php

/*
 * Answers several requests in one process, the way Octane does behind any of its servers.
 * Takes the addresses, and prints what each one got.
 */

use Illuminate\Http\Request;
use Laravel\Octane\ApplicationFactory;
use Laravel\Octane\Testing\Fakes\FakeClient;
use Laravel\Octane\Testing\Fakes\FakeWorker;

require __DIR__.'/../../vendor/autoload.php';

$requests = array_map(static function (string $address): Request {
    $request = Request::create($address);
    $request->headers->set('X-User', 'ann');

    return $request;
}, array_slice($argv, 1));
$client = new FakeClient($requests);
$worker = new FakeWorker(new ApplicationFactory(getcwd()), $client);
$worker->boot();
$worker->run();
$worker->terminate();
foreach ($client->responses as $response) {
    echo $response->getStatusCode(), "\n";
}
