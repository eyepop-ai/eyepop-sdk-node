import { describe, expect, test } from '@jest/globals'
import type { Pop } from '../../src/eyepop'
import { EyePop, MAX_POP_NAME_LENGTH, PopComponentType, validatePop } from '../../src/eyepop'

const named = (name?: string): Pop => ({ ...(name === undefined ? {} : { name }), components: [{ type: PopComponentType.INFERENCE, ability: 'eyepop.person:latest' }] })

describe('pop name (AIW-212)', () => {
    test('a name is sent as name, and a pop without one sends none', () => {
        expect(() => validatePop(named('people-counter'))).not.toThrow()
        expect(JSON.parse(JSON.stringify(named('people-counter'))).name).toBe('people-counter')
        expect(JSON.stringify(named())).not.toContain('"name"')
    })

    test.each([
        ['an alias', 'eyepop.person:latest'],
        ['spaces and unicode', 'Personenzähler Berlin ✓'],
        ['128 characters', 'x'.repeat(MAX_POP_NAME_LENGTH)],
        ['128 characters outside the BMP', '😀'.repeat(MAX_POP_NAME_LENGTH)],
        ['an empty name', ''],
    ])('accepts %s', (_name, name) => {
        expect(() => validatePop(named(name))).not.toThrow()
    })

    test.each([
        ['129 characters', 'x'.repeat(MAX_POP_NAME_LENGTH + 1), 'pop name is longer than 128 characters'],
        ['a slash', 'site/counter', 'has a slash or a control character'],
        ['a newline', 'counter\n', 'has a slash or a control character'],
        ['a NUL', 'a\u0000b', 'has a slash or a control character'],
        ['a DEL', 'a\u007fb', 'has a slash or a control character'],
        ['a C1 control', 'a\u0085b', 'has a slash or a control character'],
    ])('refuses %s', (_name, name, message) => {
        expect(() => validatePop(named(name))).toThrow(message)
    })

    test('a worker endpoint refuses a pop with a bad name at construction', () => {
        expect(() => EyePop.workerEndpoint({ isLocalMode: true, pop: named('a/b') })).toThrow('has a slash or a control character')
    })
})
