package catalog

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"time"

	"github.com/khonlabs/vittas-poc/sdks/go/vittas"

	"shop/internal/httpclient"
)

type Service struct{}

type Warehouse struct{ City string } //v2

func (s *Service) Stock(ctx context.Context, status string) (found map[string]any, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = httpclient.GetJSON(ctx, os.Getenv("UPSTREAM_URL")+"/"+status, &found)
	return found, err
}

func (s *Service) Recommend(ctx context.Context) (found map[string]any, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = httpclient.GetJSON(ctx, os.Getenv("CLOSED_URL")+"/recommendations", &found)
	return found, err
}

func (s *Service) Partner(ctx context.Context) (found map[string]any, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = httpclient.GetJSON(ctx, os.Getenv("SLOW_URL"), &found)
	return found, err
}

func (s *Service) Image(ctx context.Context, name string) (data []byte, err error) {
	defer vittas.Trace(&ctx, &err)()
	return os.ReadFile("images/" + name)
}

func (s *Service) Page(ctx context.Context, page string) (number int, err error) {
	defer vittas.Trace(&ctx, &err)()
	return strconv.Atoi(page)
}

var rates = map[string]int{"standard": 900}

func (s *Service) Rate(ctx context.Context, room string) (rate int, err error) {
	defer vittas.Trace(&ctx, &err)()
	rate, ok := rates[room]
	if !ok {
		return 0, fmt.Errorf("no rate for room type %q", room)
	}
	return rate, nil
}

func (s *Service) Compare(ctx context.Context, room string) (int, error) {
	rate, err := s.Rate(ctx, room)
	return rate - 100, err
}

type Room struct{ Price int }
type Guest struct{ Level int }

var rooms = map[string]*Room{"room_1": {Price: 900}}
var guests = map[string]*Guest{"gst_1": {Level: 1}}

func (s *Service) Move(ctx context.Context, roomID, guestID string) int {
	defer vittas.Trace(&ctx, nil)()
	if roomID == "" {
		guestID = "gst_1"
	} else {
		roomID = "room_1"
	}
	room, guest := rooms[roomID], guests[guestID]
	discount := 0
	discount += 5 * guest.Level
	return room.Price - discount
}

var ErrNotImplemented = errors.New("not implemented")

func (s *Service) ExportCSV(ctx context.Context) (err error) {
	defer vittas.Trace(&ctx, &err)()
	return ErrNotImplemented
}

func (s *Service) ExportPDF(ctx context.Context) (err error) {
	defer vittas.Trace(&ctx, &err)()
	return ErrNotImplemented
}

func (s *Service) Time(ctx context.Context, zone string) (now string, err error) {
	defer vittas.Trace(&ctx, &err)()
	location, err := time.LoadLocation(zone)
	if err != nil {
		return "", err
	}
	return time.Now().In(location).String(), nil
}

func (s *Service) Expiry(ctx context.Context, date string) (day time.Time, err error) {
	defer vittas.Trace(&ctx, &err)()
	return time.Parse("2006-01-02", date)
}
