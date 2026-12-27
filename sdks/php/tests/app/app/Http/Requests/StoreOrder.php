<?php

namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreOrder extends FormRequest
{
    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'number' => ['required', 'string'],
            'items' => ['array'],
            'items.*.amount' => ['required', 'integer', 'min:1'],
            'notes.*' => ['string'],
        ];
    }
}
