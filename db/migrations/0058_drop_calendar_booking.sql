-- This fork removed the calendar, invites/RSVP, reminders, booking links,
-- Google Calendar sync and ICS feeds. Drop their tables, children first.
DROP TABLE IF EXISTS booking_reminders;
DROP TABLE IF EXISTS booking_calendar_events;
DROP TABLE IF EXISTS bookings;
DROP TABLE IF EXISTS booking_event_type_calendars;
DROP TABLE IF EXISTS booking_availability_overrides;
DROP TABLE IF EXISTS booking_event_types;
DROP TABLE IF EXISTS calendar_connections;
DROP TABLE IF EXISTS calendar_event_attendees;
DROP TABLE IF EXISTS calendar_event_overrides;
DROP TABLE IF EXISTS calendar_event_reminders;
DROP TABLE IF EXISTS calendar_reminders_sent;
DROP TABLE IF EXISTS calendar_events;
DROP TABLE IF EXISTS message_calendar_events;
DROP TABLE IF EXISTS user_calendar_prefs;
DROP TABLE IF EXISTS user_ics_tokens;
