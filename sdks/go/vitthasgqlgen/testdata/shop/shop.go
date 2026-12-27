package shop

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/vektah/gqlparser/v2/gqlerror"

	"github.com/khonlabs/vitthas-demo/sdks/go/vitthas"
)

// Shop answers every resolver. What it does depends on the id of the order.
type Shop struct{}

type (
	query        struct{}
	mutation     struct{}
	subscription struct{}
	order        struct{}
)

func (Shop) Query() QueryResolver               { return query{} }
func (Shop) Mutation() MutationResolver         { return mutation{} }
func (Shop) Subscription() SubscriptionResolver { return subscription{} }
func (Shop) Order() OrderResolver               { return order{} }

// ErrNoStock is an error that no caller should see.
var ErrNoStock = errors.New("the warehouse does not answer")

func (query) Orders(ctx context.Context) (orders []*Order, err error) {
	defer vitthas.Trace(&ctx, &err)()
	return []*Order{{ID: "1"}, {ID: "slow"}, {ID: "3"}}, nil
}

func (query) Order(_ context.Context, id string) (*Order, error) {
	switch id {
	case "missing":
		return nil, gqlerror.Errorf("no such order")
	case "broken":
		return nil, fmt.Errorf("load order: %w", ErrNoStock)
	}
	return &Order{ID: id}, nil
}

func (query) Stock(context.Context) (int, error) {
	var shelves []int
	return shelves[len(shelves)], nil
}

func (query) Health(context.Context) (string, error) { return "ok", nil }

func (mutation) Pay(_ context.Context, id string) (*Order, error) {
	log.Println("paid", id)
	return &Order{ID: id}, nil
}

func (subscription) Paid(context.Context) (<-chan *Order, error) {
	events := make(chan *Order, 1)
	events <- &Order{ID: "slow"}
	close(events)
	return events, nil
}

func (order) Customer(ctx context.Context, of *Order) (*Customer, error) {
	if of.ID == "slow" {
		vitthas.Go(ctx, "warm the cache", func(context.Context) {})
	}
	return &Customer{Name: "Ada"}, nil
}
