const labels = {
  en: { title: 'Prime Quiz', question: 'Which number is prime?', correct: 'Correct!', incorrect: 'Incorrect' },
  ja: { title: '素数クイズ', question: '素数はどれ？', correct: '正解！', incorrect: '不正解' },
  'zh-CN': { title: '质数问答', question: '哪个数是质数？', correct: '答对了！', incorrect: '答错了' },
};

function render() {
  const text = labels[touchBar.locale] ?? labels.en;
  touchBar.setDisplay({ title: touchBar.settings.label?.trim() || text.title });
}

function isPrime(number) {
  for (let divisor = 2; divisor * divisor <= number; divisor += 1) {
    if (number % divisor === 0) return false;
  }
  return true;
}

function takeRandom(numbers) {
  return numbers.splice(Math.floor(Math.random() * numbers.length), 1)[0];
}

function createQuestion() {
  const text = labels[touchBar.locale] ?? labels.en;
  const limit = touchBar.settings.upperLimit;
  const upperLimit = Number.isInteger(limit) ? Math.max(8, Math.min(10000, limit)) : 100;
  const primes = [];
  const composites = [];
  for (let number = 2; number <= upperLimit; number += 1) {
    if (isPrime(number)) {
      if (number !== touchBar.state.answer) primes.push(number);
    } else {
      composites.push(number);
    }
  }

  const answer = takeRandom(primes);
  touchBar.state.answer = answer;
  const choices = [takeRandom(composites), takeRandom(composites), takeRandom(composites)];
  choices.splice(Math.floor(Math.random() * (choices.length + 1)), 0, answer);
  touchBar.setMenu(choices.map((number) => ({
    label: String(number),
    items: [{ id: `result-${number}`, label: number === answer ? text.correct : text.incorrect }],
  })), { title: text.question });
}

touchBar.on('visible', render);
touchBar.on('settingsChanged', render);
touchBar.on('menuOpen', createQuestion);
