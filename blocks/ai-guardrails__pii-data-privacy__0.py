from presidio_analyzer import AnalyzerEngine
from presidio_anonymizer import AnonymizerEngine

analyzer = AnalyzerEngine()
anonymizer = AnonymizerEngine()

text = "Hi, I'm Priya Shah, email priya@example.com, card 4111 1111 1111 1111."
findings = analyzer.analyze(text=text, language="en")
masked = anonymizer.anonymize(text=text, analyzer_results=findings)
print(masked.text)    # entities replaced with placeholders such as <PERSON>, <EMAIL_ADDRESS>
