<?php

namespace App\Repositories;

use App\Exceptions\ProfileUnreadable;
use Illuminate\Support\Facades\DB;

class UserRepository
{
    private function normalize(string $email): string //v2
    { //v2
        return strtolower($email); //v2
    } //v2

    public function create(string $email): void
    {
        DB::table('php_users')->insert(['email' => $email]); //v1
        DB::table('php_users')->insert(['email' => $this->normalize($email)]); //v2
    }

    public function find(string $id): string
    {
        return DB::table('php_users')->where('id', $id)->sole()->email;
    }

    public function coupons(string $id): string
    {
        return DB::table('php_user_coupons')->where('user_id', $id)->sole()->code;
    }

    public function customer(string $id): string
    {
        return DB::table('php_customers')->where('id', $id)->sole()->email;
    }

    public function profile(string $id): string
    {
        try {
            return DB::table('php_profiles')->where('id', $id)->sole()->name;
        } catch (\Exception $error) {
            throw new ProfileUnreadable("Could not load profile {$id}", previous: $error);
        }
    }

    public function settings(string $raw): array
    {
        return json_decode($raw, true, flags: JSON_THROW_ON_ERROR);
    }
}
